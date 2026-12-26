import {useDetailsDismiss} from '../Popover/useDetailsDismiss';
import {CalendarDays,ChevronDown,Shapes,UserRound} from 'lucide-react';
import {memo,startTransition,useCallback,useMemo,useOptimistic,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {BoardCompletionRange,WorkbenchCard} from '../../../api/client';
import {ProcessedDatePicker} from '../../../app/ProcessedDatePicker';
import {matchesBoardSummary,type BoardSummaryFilter} from '../../board-presentation';
import {NumberRoll} from '../../motion/number-roll';
import {Button} from '../Button/Button';
import {SegmentedControl} from '../SegmentedControl/SegmentedControl';
import './board-summary.css';

const SUMMARY_TABS=[
  {key:'all',label:'全部',tone:'neutral',note:'计数基于已加载数据。'},
  {key:'mine',label:'我负责',tone:'brand',note:'仅计当前资料中由你负责处理的事项。'},
  {key:'related',label:'与我有关',tone:'brand',note:'查看与你有关的事项；当前没有独立计数。'},
  {key:'overdue',label:'已超时',tone:'danger',note:'计入所有显示红色超时热度的事项。'},
  {key:'today',label:'今日完成',tone:'success',note:'按北京时间完成时间统计，沿当前日期与查询范围。'},
] as const;
type SummaryTabKey=(typeof SUMMARY_TABS)[number]['key'];

const SummaryTab=memo(function SummaryTab({tabKey,label,tone,count,description,active,disabled,animateCount,onActivate}:{
  tabKey:SummaryTabKey;label:string;tone:'neutral'|'brand'|'danger'|'success';count:number|null;description:string;active:boolean;disabled:boolean;animateCount:boolean;onActivate:(key:SummaryTabKey)=>void;
}){
  const handlePress=useCallback(()=>{onActivate(tabKey);},[onActivate,tabKey]);
  return <Button tone="ghost" className="ds-summary-card" data-summary-filter={tabKey} data-summary-tone={tone}
    {...(tabKey==='related'?{'data-action':'related-scope'}:{})} data-overdue={tabKey==='overdue'&&count!==null&&count>0?'true':undefined}
    aria-label={label+(count===null?'':' '+count)} aria-pressed={active} aria-disabled={disabled} title={description}
    onPress={handlePress}>
    <span className="ds-summary-label">{label}</span>{count===null?null:<strong className="ds-summary-value"><NumberRoll value={count} animate={animateCount}/></strong>}
  </Button>;
});

export const BoardSummary=memo(function BoardSummary({items,now,selected,onSelect,mineAvailable,loading,partial,blocked,scope,relatedAvailable,onScope,animateCount=false}:{
  items:readonly WorkbenchCard[];now:number;selected:BoardSummaryFilter|null;
  onSelect:(value:BoardSummaryFilter|null)=>void;mineAvailable:boolean;loading:boolean;partial:boolean;blocked:boolean;
  scope:'team'|'related';relatedAvailable:boolean;onScope:(value:'team'|'related')=>void;animateCount?:boolean;
}){
  const counts=useMemo(()=>{
    let mine=0,overdue=0,today=0;
    if(!loading&&!partial){
      for(const item of items){
        if(mineAvailable&&matchesBoardSummary(item,'mine',now))mine++;
        if(matchesBoardSummary(item,'overdue',now))overdue++;
        if(matchesBoardSummary(item,'today',now))today++;
      }
    }
    return {all:items.length,mine,overdue,today};
  },[items,now,loading,partial,mineAvailable]);
  const activateRef=useRef<(key:SummaryTabKey)=>void>(()=>{});
  activateRef.current=(key:SummaryTabKey)=>{
    const metric=key==='mine'||key==='overdue'||key==='today'?key:null;
    if(blocked||loading||key==='mine'&&!mineAvailable||key==='related'&&!relatedAvailable)return;
    if(metric)onSelect(selected===metric?null:metric);
    else{onSelect(null);onScope(key==='related'?'related':'team');}
  };
  const onActivate=useCallback((key:SummaryTabKey)=>{activateRef.current(key);},[]);
  return <div className="ds-board-summary scope-tabs" role="group" aria-label="工作范围">
    {SUMMARY_TABS.map(({key,label,tone,note})=>{
      const unavailable=partial||(key==='mine'&&!mineAvailable),metric=key==='mine'||key==='overdue'||key==='today'?key:null;
      const count=loading||unavailable||key==='related'?null:metric?counts[metric]:counts.all;
      const description=(key==='all'?'已加载 '+items.length+' 项；':'基于已加载的 '+items.length+' 项。')+note+(loading?'正在读取，暂不显示计数。':partial?'部分事项读取失败，暂无法统计。':key==='mine'&&!mineAvailable?'当前没有本人处理关系资料，暂无法统计。':'');
      const active=metric?selected===metric:!selected&&(key==='related'?scope==='related':scope==='team');
      const disabled=blocked||loading||key==='mine'&&!mineAvailable||key==='related'&&!relatedAvailable;
      return <SummaryTab key={key} tabKey={key} label={label} tone={tone} count={count} description={description} active={active} disabled={disabled} animateCount={animateCount} onActivate={onActivate}/>;
    })}
  </div>;
});

/** Decorations only: selection and the original Select controller remain with the caller. */
export function BoardFilterPill({active,label,onClear,blocked,children}:{active:boolean;label:string;onClear:()=>void;blocked:boolean;children:ReactNode}){
  return <div className="ds-board-filter-pill" data-filter-active={active?'true':undefined}><span className="ds-board-filter-icon" aria-hidden="true">{label==='类别'?<Shapes/>:<UserRound/>}</span>{children}{active?<Button tone="ghost" isIconOnly size="sm" aria-label={'清除'+label+'筛选'} isDisabled={blocked} onPress={onClear}>×</Button>:null}</div>;
}

const dateLabels={today:'今天',recent:'近两天',week:'近 7 天',month:'本月'} as const;
type Preset=keyof typeof dateLabels;
type DateSelection={range:BoardCompletionRange;dates?:{from:string;to:string}|undefined};
const dateKey=(range:BoardCompletionRange,dates?:{from:string;to:string})=>[range,dates?.from??'',dates?.to??''].join(':');
export const BoardDatePresets=memo(function BoardDatePresets({range,dates,now,blocked,editingBlocked,onApply}:{range:BoardCompletionRange;dates?:{from:string;to:string}|undefined;now:number;blocked:boolean;editingBlocked:boolean;onApply:(range:BoardCompletionRange,dates?:{from:string;to:string})=>void}){
  const panel=useRef<HTMLDetailsElement>(null),day=new Date(now+8*3_600_000).toISOString().slice(0,10);
  useDetailsDismiss(panel);
  const [choice,setChoice]=useState<{key:string;preset:Preset|'custom'}|null>(null);
  const key=dateKey(range,dates);
  // Keep one draft per opening. A delayed preset commit must not tear down
  // the two date inputs, move focus, or replace a date already being edited.
  const editorSequence=useRef(0);
  const [picker,setPicker]=useState<(DateSelection&{session:number})|null>(null);
  const week=new Date(Date.parse(day+'T00:00:00Z')-6*86_400_000).toISOString().slice(0,10),month=day.slice(0,8)+'01';
  const selected:Preset|'custom'=choice?.key===key&&(choice.preset==='custom'||range==='recent'||dates?.to===day)?choice.preset:range==='recent'?'recent':range==='custom'&&dates?.to===day?(dates.from===day?'today':dates.from===week?'week':dates.from===month?'month':'custom'):'custom';
  const [highlight,highlightPreset]=useOptimistic(selected);
  const customSelected=highlight==='custom';
  const caption=range==='all'?'全部日期':selected==='custom'&&dates?dates.from.slice(5).replace('-','/')+'–'+dates.to.slice(5).replace('-','/'):selected==='custom'?'自定义':dateLabels[selected];
  const selectionFor=(preset:Preset):DateSelection=>preset==='recent'
    ?{range:'recent'}
    :{range:'custom',dates:{from:preset==='today'?day:preset==='week'?week:month,to:day}};
  const togglePicker=(open:boolean)=>{
    if(!open){setPicker(null);return;}
    const selection=highlight==='custom'?{range,dates}:selectionFor(highlight);
    setPicker({...selection,session:++editorSequence.current});
  };
  const select=(preset:Preset)=>{
    if(blocked)return;
    if(panel.current)panel.current.open=false;
    const {range:mode,dates:next}=selectionFor(preset);
    // Paint the pressed preset independently of the router and table render.
    startTransition(()=>{
      highlightPreset(preset);
      setChoice({key:dateKey(mode,next),preset});
      onApply(mode,next);
    });
  };
  const presets=(compact=false)=>(Object.keys(dateLabels) as Preset[]).map(key=><Button key={key} tone="ghost" data-date-preset={key} data-compact={compact?'true':undefined} aria-pressed={!compact&&highlight===key} {...(compact&&highlight===key?{'aria-current':'date' as const}:{})} isDisabled={blocked} onPress={()=>select(key)}>{dateLabels[key]}</Button>);
  return <div className="ds-board-dates" data-tip="日期仅影响已处理列，未完成事项不限日期">
    <div className="ds-date-segments"><SegmentedControl className="ds-date-presets" aria-label="已处理日期预设">{presets()}</SegmentedControl>
      <details ref={panel} onToggle={event=>togglePicker(event.currentTarget.open)} className="ds-toolbar-filters ds-date-custom"><summary className="ds-toolbar-date-filter" data-date-preset="custom" aria-pressed={customSelected} data-date-selected={customSelected?'true':undefined} aria-current={customSelected?'true':undefined} data-action="open-handled-date-filter" aria-label="筛选已处理日期" aria-disabled={blocked} onClick={event=>{if(blocked)event.preventDefault();}}>
        <span className="ds-date-wide"><CalendarDays aria-hidden="true"/>{selected==='custom'?caption:'自定义'}</span><span className="ds-date-compact">已处理 · {caption}<ChevronDown aria-hidden="true"/></span>
      </summary><div className="ds-toolbar-filter-content"><div className="ds-date-mobile-presets">{presets(true)}</div>
        {picker?<ProcessedDatePicker key={picker.session} range={picker.range} dates={picker.dates} now={now} blocked={blocked} editingBlocked={editingBlocked} onApply={(value,next)=>{setChoice({key:dateKey(value,next),preset:'custom'});onApply(value,next);if(panel.current)panel.current.open=false;}}/>:null}
      </div></details>
    </div>
  </div>;
});
