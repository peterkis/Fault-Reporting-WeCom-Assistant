import {Checkbox,Fieldset,Input,Label,ListBox,TextArea} from '@heroui/react';
import {useEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {useNavigationType} from 'react-router';
import {WorkbenchSelect} from '../../app/WorkbenchSelect';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {Button} from '../../design/components/Button/Button';
import type {WorkbenchReporterCandidate,WorkbenchReporterCandidates} from '../../../../../contracts/workbench_reporter_candidates_contracts';
import {RequiredMark,type useManualReportValidation} from './ManualReportValidation';

interface Directory {
  enabled:boolean;
  page:WorkbenchReporterCandidates|null;
  selected:WorkbenchReporterCandidate|null;
  searching:boolean;
  feedback:ReactNode;
  onEdit:()=>void;
  onChoose:(candidate:WorkbenchReporterCandidate)=>void;
  onNext:()=>void;
  fallback:ReactNode;
}

interface FieldsProps {
  value:ManualReportInput;
  change:(value:ManualReportInput)=>void;
  validation:ReturnType<typeof useManualReportValidation>;
  disabled:boolean;
  draftStatus:string;
  team?:ReactNode;
  directory?:Directory;
}

/** Both modes share presentation, while each owner keeps its own draft, permissions and command. */
export function ManualReportFields({value,change,validation,disabled,draftStatus,team,directory}:FieldsProps){
  const name=useRef<HTMLInputElement>(null),fields=useRef<HTMLDivElement>(null);
  const navigation=useNavigationType();
  const entry=useRef(navigation!=='POP');
  useEffect(()=>{
    if(!entry.current||disabled||draftStatus==='loading')return;
    entry.current=false;
    // Only an explicit new report or mode change. Never interrupt restoration or an active field.
    if((draftStatus!=='disabled'&&draftStatus!=='ready')||document.activeElement!==document.body)return;
    const first=team?fields.current?.querySelector<HTMLElement>('[data-manual-team] [data-slot=select-trigger]'):name.current;
    first?.focus({preventScroll:true});
  },[disabled,draftStatus,team]);

  const [active,setActive]=useState<WorkbenchReporterCandidate|null>(null);
  const [dismissed,setDismissed]=useState(false);
  const choices=directory?.page?.candidates??[];
  useEffect(()=>{setActive(null);},[directory?.page]);
  const expanded=Boolean(directory?.enabled&&!dismissed&&choices.length);
  const index=expanded&&active?choices.indexOf(active):-1;
  const activeId=index>=0?'manual-candidate-'+index:undefined;
  useEffect(()=>{
    if(activeId)document.getElementById(activeId)?.scrollIntoView({block:'nearest'});
  },[activeId]);

  const dismiss=()=>{setActive(null);setDismissed(true);};
  const choose=(item:WorkbenchReporterCandidate)=>{
    if(disabled||!directory?.enabled||!choices.includes(item))return;
    directory.onChoose(item);name.current?.focus({preventScroll:true});dismiss();
  };
  const onKeyDown=(event:KeyboardEvent<HTMLInputElement>)=>{
    if(event.nativeEvent.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey)return;
    // Selection removes the options before keyup. Repeated keydowns from
    // that same Enter must never turn into an implicit form submission.
    if(event.key==='Enter'&&event.repeat){event.preventDefault();return;}
    if(event.key==='Tab'){dismiss();return;}
    if(event.key==='Escape'&&expanded){event.preventDefault();event.stopPropagation();dismiss();return;}
    if(!choices.length)return;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();setDismissed(false);
      const next=event.key==='ArrowDown'?Math.min(index+1,choices.length-1):index<0?choices.length-1:Math.max(index-1,0);
      setActive(choices[next]??null);return;
    }
    if(event.key==='Enter'&&expanded){
      event.preventDefault();
      if(index>=0&&active)choose(active);
    }
  };

  return <Fieldset disabled={disabled}>
    <Fieldset.Legend className="sr-only">本次报修情况</Fieldset.Legend>
    <div ref={fields} className="manual-report-fields" data-self={Boolean(team)}>
      {team}
      <WorkbenchSelect label="来源" aria-label="报修来源" value={value.source} onChange={event=>change({...value,source:event==='ON_SITE'?'ON_SITE':'PHONE'})} isDisabled={disabled}>
        <ListBox.Item id="PHONE" textValue="电话代录">电话代录<ListBox.ItemIndicator/></ListBox.Item>
        <ListBox.Item id="ON_SITE" textValue="现场代录">现场代录<ListBox.ItemIndicator/></ListBox.Item>
      </WorkbenchSelect>
      <Label><span>报修人姓名<RequiredMark/></span>
        <Input aria-label="报修人姓名" {...validation.inputProps('name')} ref={name} required autoComplete="off"
          role={directory?.enabled?'combobox':undefined} aria-autocomplete={directory?.enabled?'list':undefined}
          aria-controls={expanded?'reporter-candidates':undefined} aria-expanded={directory?.enabled?expanded:undefined}
          aria-activedescendant={activeId} onKeyDown={directory?.enabled?onKeyDown:undefined}
          onFocus={()=>setDismissed(false)}
          onBlur={event=>{
            // Do not move an in-form pointer target between press and release.
            if(event.relatedTarget&&!event.currentTarget.form?.contains(event.relatedTarget))dismiss();
          }}
          value={value.name} onChange={event=>{setActive(null);setDismissed(false);directory?.onEdit();change({...value,name:event.target.value});}}/>
        {validation.errorNode('name')}
      </Label>
      {directory?.selected?<p data-selected-reporter>已选择：{directory.selected.display_name} · {directory.selected.departments.join('、')||'未提供科室'}</p>:
        <Label><span>联系方式<RequiredMark/></span><Input aria-label="联系方式" {...validation.inputProps('contact')} required value={value.contact} onChange={event=>change({...value,contact:event.target.value})}/>{validation.errorNode('contact')}</Label>}
    </div>
    {expanded?<div id="reporter-candidates" role="listbox" aria-label="可选择报修人">
      {choices.map((item,i)=><Button type="button" role="option" id={'manual-candidate-'+i} key={item.candidate_ref} tabIndex={-1} aria-selected={false} data-active={i===index} onClick={()=>choose(item)} tone="ghost">
        {item.display_name} · {item.departments.join('、')||'未提供科室'}
      </Button>)}
    </div>:null}
    {directory&&(directory.feedback||directory.fallback||directory.page?.next_cursor)?<div className="manual-reporter-actions">
      {directory.feedback}
      {directory.enabled&&directory.page?.next_cursor?<Button type="button" isDisabled={directory.searching} onClick={()=>{setDismissed(false);directory.onNext();}} tone="secondary">下一页候选</Button>:null}
      {directory.fallback}
    </div>:null}
    <div className="manual-report-place">
      {!directory?.selected?<Label>报修人科室（可不填）<Input aria-label="报修人科室" value={value.department} onChange={event=>change({...value,department:event.target.value})}/></Label>:null}
      <div className="manual-location">
        <Label><span>位置{!value.unknown?<RequiredMark/>:null}</span>
          <Input aria-label="故障位置" {...validation.inputProps('location')} required={!value.unknown} disabled={value.unknown||disabled} value={value.location} onChange={event=>change({...value,location:event.target.value})}/>
          {validation.errorNode('location')}
        </Label>
        <Checkbox aria-label="位置暂不清楚" isSelected={value.unknown} onChange={event=>change({...value,unknown:event})} isDisabled={disabled} className="manual-report-check">
          <Checkbox.Content><Checkbox.Control><Checkbox.Indicator/></Checkbox.Control>位置暂不清楚</Checkbox.Content>
        </Checkbox>
      </div>
    </div>
    <Label><span>故障描述<RequiredMark/></span>
      <TextArea aria-label="故障描述" {...validation.inputProps('description')} required rows={4} value={value.description} onChange={event=>change({...value,description:event.target.value})}/>
      {validation.errorNode('description')}
      <small id="manual-description-hint">不填写患者资料、口令或其它敏感业务记录。<span>{Array.from(value.description).length} / 4000</span></small>
    </Label>
  </Fieldset>;
}
