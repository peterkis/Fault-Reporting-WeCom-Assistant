import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Checkbox,Input,ListBox} from '@heroui/react';
import {UsersRound,RefreshCw} from 'lucide-react';
import {ApiError,staffDirectory,type Principal,type StaffChange,type StaffView} from '../../api/client';
import {WorkbenchSelect} from '../../app/WorkbenchSelect';
import {Button} from '../../design/components/Button/Button';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {SearchField} from '../../design/components/SearchField/SearchField';
import {WorkbenchLink} from '../../app/WorkbenchLink';
import './staff.css';

const states:Record<string,string>={active:'已开通',protected:'管理员或调度员',blocked:'身份异常',pending:'待本人扫码',none:'未授权'};
const labels={grant:'授权',revoke:'撤销授权',join:'加入处理组',leave:'移出处理组',create:'创建处理组',rename:'修改组名'};
type Action=keyof typeof labels;

function inDepartment(ids:string[],parent:string,depts:StaffView['departments']){
  if(!parent)return true;
  return ids.some(id=>{
    let cursor:string|null=id;
    for(let i=0;cursor&&i<depts.length;i++){
      if(cursor===parent)return true;
      cursor=depts.find(d=>d.id===cursor)?.parent??null;
    }
    return false;
  });
}

export function StaffSettings({principal,onBlockedChange}:{principal:Principal;onBlockedChange:(busy:boolean)=>void}){
  const enabled=principal.staff_management_enabled&&principal.roles.includes('ADMIN');
  const [view,setView]=useState<StaffView|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [team,setTeam]=useState(''),[department,setDepartment]=useState(''),[keyword,setKeyword]=useState('');
  const [selected,setSelected]=useState<string[]>([]),[intent,setIntent]=useState<StaffChange|null>(null);
  const [edit,setEdit]=useState<'create'|'rename'|null>(null),[name,setName]=useState('');
  const controller=useRef<AbortController|null>(null);
  const root=useRef<HTMLElement>(null),returnTo=useRef<Action|null>(null);
  const search=useRef<HTMLInputElement>(null),groupName=useRef<HTMLInputElement>(null),confirmation=useRef<HTMLDivElement>(null);
  const feedback=useRef<HTMLDivElement>(null),focusResult=useRef(false);
  useLayoutEffect(()=>{
    if(focusResult.current)return;
    if(intent)confirmation.current?.focus();
    else if(edit)groupName.current?.focus();
    else if(returnTo.current)root.current?.querySelector<HTMLButtonElement>('[data-staff-action="'+returnTo.current+'"]')?.focus();
    returnTo.current=null;
  },[edit,intent]);
  useLayoutEffect(()=>{
    if(busy||!focusResult.current)return;
    focusResult.current=false;
    feedback.current?.focus();
  },[busy,notice]);
  async function load(command?:StaffChange){
    if(!enabled||controller.current)return;
    const current=new AbortController();
    controller.current=current;
    setBusy(true);setNotice('');
    if(command)onBlockedChange(true);
    try{
      const next=await staffDirectory(current.signal,command,principal.csrf_token);
      if(current.signal.aborted)return;
      setView(next);setSelected([]);setIntent(null);setEdit(null);
      if(command?.action==='create')setTeam(next.teams.find(t=>t.name===command.name)?.id??'');
      else if(!next.teams.some(t=>t.id===team))setTeam('');
      if(!next.departments.some(d=>d.id===department))setDepartment('');
      if(command)setNotice(command.action==='grant'?'已保存预授权。本人首次扫码并验证通过后，自动加入指定处理组。':'已保存更改。');
    }catch(error){
      if(current.signal.aborted)return;
      if(error instanceof ApiError&&[401,403,404].includes(error.status)){
        setView(null);setIntent(null);setSelected([]);setEdit(null);setNotice('当前账号无法维护人员名单。');
      }else if(error instanceof ApiError&&error.status===409){
        setIntent(null);setNotice(error.code==='P2_016_ASSIGNMENT_STATE_CONFLICT'?'请先转交尚未完成的工单，再移出处理人。':'名单已变化、组名重复或这是最后一个处理组，请刷新后核对。');
      }else if(command)setNotice('保存结果待确认。请用原操作重试，或刷新名单核对。');
      else{setView(null);setNotice('人员目录暂不可用，请稍后刷新。');}
    }finally{
      if(!current.signal.aborted){
        focusResult.current=!!command&&(document.activeElement===document.body||!!confirmation.current?.contains(document.activeElement));
        controller.current=null;setBusy(false);onBlockedChange(false);
      }
    }
  }
  useEffect(()=>{
    if(enabled)void load();
    return()=>{controller.current?.abort();controller.current=null;onBlockedChange(false);};
  },[enabled,principal.principal_id]);
  const teams=view?.teams??[],people=view?.people??[],departments=view?.departments??[];
  const currentTeam=teams.find(t=>t.id===team);
  const visible=people.filter(p=>inDepartment(p.departments,department,departments)&&
    (p.name+' '+p.employee).toLowerCase().includes(keyword.trim().toLowerCase()));
  const available=visible.filter(p=>p.status!=='blocked').map(p=>p.employee);
  const selectedIds=new Set(selected),visibleIds=new Set(visible.map(p=>p.employee));
  const picked=people.filter(p=>selectedIds.has(p.employee));
  const hiddenCount=picked.filter(p=>!visibleIds.has(p.employee)).length;
  const intendedIds=new Set(intent?.employees);
  const affected=picked.filter(p=>intendedIds.has(p.employee));
  const affectedHidden=affected.filter(p=>!visibleIds.has(p.employee)).length;
  const all=available.length>0&&available.every(id=>selectedIds.has(id));
  function toggle(ids:string[],add:boolean){
    setSelected(old=>add?[...new Set([...old,...ids])]:old.filter(id=>!ids.includes(id)));
  }
  const locked=busy||!!intent;
  function eligible(action:Action){
    return picked.filter(p=>{
      if(action==='grant')return p.status==='none';
      if(action==='revoke')return p.status==='active'||p.status==='pending';
      if(p.status!=='active'&&p.status!=='protected')return false;
      return action==='join'?!p.teams.includes(team):action==='leave'&&p.teams.includes(team);
    });
  }
  function prepare(action:Action){
    if(!view||locked)return;
    const naming=action==='create'||action==='rename';
    setNotice('');
    setIntent({action,revision:view.revision,team:action==='create'||action==='revoke'?'':team,name:naming?name.trim():'',
      employees:naming?[]:eligible(action).map(p=>p.employee),client_command_id:crypto.randomUUID()});
  }
  return <section ref={root} className="workspace ds-page staff-settings">
    <PageHeader title="人员授权与处理组" icon={<UsersRound/>} actions={<><Button tone="ghost" isDisabled={!enabled||busy} onPress={()=>void load()}><RefreshCw/>刷新名单</Button><WorkbenchLink to="/" aria-disabled={busy} onClick={event=>{if(busy)event.preventDefault();}}>返回工作台</WorkbenchLink></>}/>
    {!enabled?<div role="alert">仅管理员可以维护人员名单。</div>:<>
      {notice?<div ref={feedback} tabIndex={-1} className="staff-notice" role="status">{notice}</div>:null}
      {busy?<div role="status">{intent?'正在保存…':'正在更新人员名单…'}</div>:null}
      {view?<><div className="staff-controls">
        <WorkbenchSelect label="处理组" value={team} isDisabled={locked||!!edit} onChange={value=>{setTeam(value);setNotice('');}}>
          <ListBox.Item id="" textValue="请选择处理组">请选择处理组</ListBox.Item>
          {teams.map(t=><ListBox.Item id={t.id} key={t.id} textValue={t.name}>{t.name}<ListBox.ItemIndicator/></ListBox.Item>)}
        </WorkbenchSelect>
        {edit?<><Input ref={groupName} aria-label="处理组名称" placeholder="输入组名" maxLength={64} disabled={locked} value={name} onChange={e=>setName(e.target.value)}/>
          <Button tone="primary" isDisabled={locked||!name.trim()||teams.some(t=>t.name===name.trim())} onPress={()=>prepare(edit)}>保存组名</Button>
          <Button tone="ghost" isDisabled={locked} onPress={()=>{returnTo.current=edit;setEdit(null);}}>取消</Button></>:<>
          <Button data-staff-action="create" tone="secondary" isDisabled={locked} onPress={()=>{setEdit('create');setName('');}}>新建处理组</Button>
          <Button data-staff-action="rename" tone="ghost" isDisabled={locked||!currentTeam} onPress={()=>{setEdit('rename');setName(currentTeam?.name??'');}}>修改组名</Button></>}
      </div>
      <div className="staff-controls">
        <WorkbenchSelect label="部门（含下属部门）" value={department} isDisabled={locked} onChange={setDepartment}>
          <ListBox.Item id="" textValue="全部部门">全部部门</ListBox.Item>
          {departments.map(d=><ListBox.Item id={d.id} key={d.id} textValue={d.name}>{d.name}<ListBox.ItemIndicator/></ListBox.Item>)}
        </WorkbenchSelect>
        <SearchField ref={search} aria-label="搜索姓名或工号" placeholder="姓名或工号" value={keyword} disabled={locked} onChange={e=>setKeyword(e.target.value)} onClear={()=>{setKeyword('');search.current?.focus();}}/>
        <Button tone="ghost" isDisabled={locked||!selected.length} onPress={()=>setSelected([])}>清空选择</Button>
      </div>
      <div className="staff-help" role="status">
        计算机中心共 {people.length} 人，当前显示 {visible.length} 人，已选 {picked.length} 人。
        {hiddenCount>0?<strong>其中 {hiddenCount} 人不在当前结果中。</strong>:null}
        {!team?'请先选择处理组，再勾选需要授权的人员。':null}切换部门保留勾选，同一工号只计一次。
      </div>
      <div className="staff-actions">
        {(['grant','join','leave','revoke'] as const).map(action=>{
          const count=eligible(action).length;
          return <Button key={action} data-staff-action={action} tone={action==='grant'?'primary':action==='revoke'?'danger':'secondary'} isDisabled={locked||!!edit||!count||(!team&&action!=='revoke')} onPress={()=>prepare(action)}>{labels[action]}{count?' · '+count:''}</Button>;
        })}
      </div>
      {intent?<div ref={confirmation} className="staff-confirm" role="group" tabIndex={-1} aria-label="确认更改" aria-describedby="staff-summary">
        <div id="staff-summary">
          <strong>{labels[intent.action]} {intent.action==='rename'?currentTeam?.name+' → '+intent.name:intent.name||currentTeam&&intent.team&&currentTeam.name}{affected.length?' · '+affected.length+' 人':''}</strong>
          {affectedHidden>0?<span>（含 {affectedHidden} 人不在当前结果中）</span>:null}
        </div>
        {affected.length?<ul className="staff-review-list" aria-label="本次操作名单" tabIndex={0}>
          {affected.map(person=><li key={person.employee}>{person.name}（{person.employee}）</li>)}
        </ul>:null}
        {intent.action==='grant'?<div>仅开通普通处理权限。首次扫码验证通过后才能登录、接单并查看组内工单。</div>:intent.action==='revoke'?<div>将取消预授权或移除全部组内权限，并结束已登录的工作台会话。</div>:null}
        <Button tone="secondary" isDisabled={busy} onPress={()=>{returnTo.current=intent.action;setIntent(null);}}>取消</Button>
        <Button tone="primary" isDisabled={busy} onPress={()=>void load(intent)}>确认{labels[intent.action]}</Button>
      </div>:null}
      <div className="staff-list">
        <div className="staff-row staff-head"><Checkbox aria-label="全选当前结果" isSelected={all} isIndeterminate={!all&&available.some(id=>selectedIds.has(id))} isDisabled={locked||!available.length} onChange={add=>toggle(available,add)}><Checkbox.Content><Checkbox.Control><Checkbox.Indicator/></Checkbox.Control></Checkbox.Content></Checkbox><span>姓名 · 工号</span><span>所在部门</span><span>工作台权限</span><span>处理组</span></div>
        {visible.map(p=><div className="staff-row" key={p.employee}>
          <Checkbox aria-label={p.name+' '+p.employee} isSelected={selectedIds.has(p.employee)} isDisabled={locked||p.status==='blocked'} onChange={add=>toggle([p.employee],add)}><Checkbox.Content><Checkbox.Control><Checkbox.Indicator/></Checkbox.Control></Checkbox.Content></Checkbox>
          <span><strong>{p.name||'姓名待核对'}</strong> <small>{p.employee}</small></span>
          <span>{departments.filter(d=>p.departments.includes(d.id)).map(d=>d.name).join('、')}</span>
          <span data-access={p.status} title={p.status==='pending'?'请本人用已授权的企微账号扫码。若验证失败，请核对企微姓名、应用可见范围和通讯录账号。'
            :p.status==='blocked'?'请核对在职状态、工号及企微账号是否唯一。':undefined}>{states[p.status]}</span>
          <span>{p.teams.map(id=>teams.find(t=>t.id===id)?.name??'已停用').join('、')||'—'}</span>
        </div>)}
        {!visible.length?<div className="staff-help">没有匹配的同事</div>:null}
      </div></>:null}
    </>}
  </section>;
}
