import {ComboBox,Header,Input,Label,ListBox} from '@heroui/react';
import {useContext,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {ComboBoxStateContext} from 'react-aria-components/ComboBox';
import {ApiError} from '../../api/client';
import {GenderIcon} from '../../design/components/GenderIcon/GenderIcon';
import {Button} from '../../design/components/Button/Button';
import {Kbd} from '../../design/components/Kbd/Kbd';
import {RequiredMark,type useManualReportValidation} from './ManualReportValidation';
import {readSuggestions,searchTerm,type ReporterPage,type ReporterPick} from './reporter-suggestions';
import './reporter-combo-box.css';

export interface ReporterLookup {
  csrf:string|null;
  onChoose:(pick:ReporterPick)=>void;
  onManual:()=>void;
  onUnauthorized:(error:ApiError)=>void;
}

interface Props extends ReporterLookup {
  name:RefObject<HTMLInputElement|null>;
  value:string;
  onEdit:(value:string)=>void;
  validation:ReturnType<typeof useManualReportValidation>;
  disabled:boolean;
}
interface Search {term:string;cursor:string|null;version:string|null;due:number}
interface Result {request:Search;page?:ReporterPage;notice?:string}

// Manual triggering prevents the unfiltered collection from opening on focus.
// React Aria owns navigation and the input's aria-activedescendant relationship.
function PopupState({visible}:{visible:boolean}){
  const state=useContext(ComboBoxStateContext);
  useLayoutEffect(()=>{
    if(!state)return;
    if(visible&&!state.isOpen)state.open(null,'input');
    if(!visible&&state.isOpen)state.close();
  },[state,visible]);
  return null;
}

export function ReporterComboBox({name,value,onEdit,validation,disabled,csrf,onChoose,onManual,onUnauthorized}:Props){
  const [search,setSearch]=useState<Search|null>(null);
  const [result,setResult]=useState<Result|null>(null);
  const [composing,setComposing]=useState(false);
  const insertion=useRef<{left:string;right:string}|null>(null);
  const current=useRef<Search|null>(null);
  const unauthorized=useRef(onUnauthorized);
  useLayoutEffect(()=>{unauthorized.current=onUnauthorized;},[onUnauthorized]);
  function start(next:Omit<Search,'due'>|null){
    // Count from the keystroke. Rendering the form should not add another
    // debounce interval, and an explicit next page is ready immediately.
    const pending=next?{...next,due:performance.now()+(next.cursor?0:80)}:null;
    current.current=pending;
    setSearch(pending);
    setResult(null);
  }
  function edit(raw:string){
    const term=searchTerm(raw);
    if(!term){start(null);return;}
    if(current.current?.term!==term)start({term,cursor:null,version:null});
  }
  useEffect(()=>{
    if(!search||disabled)return;
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      try{
        const page=await readSuggestions(search.term,search.cursor,csrf,controller.signal);
        if(controller.signal.aborted||current.current!==search)return;
        if(search.version&&page.version!==search.version)throw new ApiError(409,'CURSOR_INVALID');
        setResult({request:search,page});
      }catch(error){
        if(controller.signal.aborted||current.current!==search)return;
        if(error instanceof ApiError&&error.status===401){unauthorized.current(error);return;}
        setResult({request:search,notice:error instanceof ApiError&&error.status===409
          ?'通讯录已更新，请重新检索。':'暂时无法检索，可以手填。'});
      }
    },Math.max(0,search.due-performance.now()));
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[search,csrf,disabled]);

  const active=result&&search===result.request&&!disabled?result:null;
  const page=active?.page;
  const rows=page?.groups.flatMap(group=>group.rows)??[];
  const ambiguous=rows.some(row=>row.ambiguous);
  const choose=(id:unknown)=>{
    if(!id||disabled||insertion.current||!search||search!==current.current)return;
    const row=rows.find(item=>item.choice.relationship_ref===id);
    if(!row||row.ambiguous)return;
    start(null);
    const {choice,name,department,sex}=row;
    onChoose({choice,name,department,...(sex?{sex}:{})});
  };
  const next=()=>{
    if(!page?.next||!search||insertion.current||current.current!==search)return;
    name.current?.focus({preventScroll:true});
    start({term:search.term,cursor:page.next,version:page.version});
  };
  return <div className="reporter-picker" onKeyDownCapture={event=>{
    if(event.target!==name.current||event.nativeEvent.isComposing||insertion.current||event.keyCode===229)return;
    if(event.key==='Tab'||event.key==='Escape'){
      if(event.key==='Escape'&&search)event.preventDefault();
      event.stopPropagation();start(null);return;
    }
    if(event.key==='PageDown'&&page?.next){
      event.preventDefault();event.stopPropagation();if(!event.repeat)next();return;
    }
    if(event.key==='Enter'){
      event.stopPropagation();event.preventDefault();
      if(event.repeat||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
      const focused=name.current?.getAttribute('aria-activedescendant');
      if(focused)choose(document.getElementById(focused)?.dataset.relationship);
    }
  }}>
    <ComboBox aria-label="报修人姓名" menuTrigger="manual" allowsCustomValue allowsEmptyCollection
      inputValue={value} value={null} onChange={choose} defaultFilter={()=>true}
      isDisabled={disabled} isInvalid={validation.error('name')} isRequired>
      <Label>报修人姓名</Label>
      <Input data-manual-reporter-name ref={name} aria-label="报修人姓名" autoComplete="off"
        {...validation.inputProps('name')}
        onCompositionStart={event=>{
          const field=event.currentTarget;
          insertion.current={left:field.value.slice(0,field.selectionStart??0),right:field.value.slice(field.selectionEnd??field.value.length)};
          setComposing(true);start(null);
        }}
        onCompositionUpdate={event=>{
          const at=insertion.current;
          if(at)edit(event.data?at.left+event.data+at.right:'');
        }}
        onCompositionEnd={event=>{
          const at=insertion.current;
          insertion.current=null;setComposing(false);
          if(at)edit(event.data?at.left+event.data+at.right:event.currentTarget.value);
        }}
        onInput={event=>{
          const text=event.currentTarget.value;
          onEdit(text);edit(text);
        }}
        onBlur={event=>{
          if(!event.relatedTarget?.closest('.reporter-suggestions'))start(null);
        }}/>
      <PopupState visible={Boolean(active)}/>
      <ComboBox.Popover className="reporter-suggestions" placement="bottom start" offset={6}>
        <ListBox aria-label="按科室选择报修人" renderEmptyState={()=>active?.notice??(page?.state==='NOT_READY'?'通讯录暂不可用，可以手填。':'没找到匹配人员，可以手填。')}>
          {page?.groups.map(group=><ListBox.Section key={group.id} id={group.id}>
            <Header>{group.name}</Header>
            {group.rows.map(item=><ListBox.Item key={item.choice.relationship_ref} id={item.choice.relationship_ref}
              data-relationship={item.choice.relationship_ref} textValue={item.name}
              isDisabled={item.ambiguous||composing}>
              <span>{item.name}</span><GenderIcon gender={item.sex}/>
            </ListBox.Item>)}
          </ListBox.Section>)}
        </ListBox>
        <div className="reporter-picker-footer" onMouseDown={event=>event.preventDefault()}>
          <span>{composing?'组字预览，选字后再选择人员':ambiguous?'同科室同名，无法区分时请手填'
            :page?.next?<><Kbd keys={['PgDn']} decorative={false}/> 继续查看</>
            :rows.length?'↑ ↓ 选择，回车确认':'可换个关键词再试'}</span>
          {page?.next?<Button type="button" size="sm" tone="ghost" isDisabled={composing} onPress={next}>下一页</Button>:null}
          <Button type="button" size="sm" tone="ghost" isDisabled={composing} onPress={()=>{start(null);onManual();}}>改为手填</Button>
          {page?.staleAt?<small>上次更新 {page.staleAt}</small>:null}
        </div>
      </ComboBox.Popover>
    </ComboBox>
    {validation.errorNode('name')}
  </div>;
}
