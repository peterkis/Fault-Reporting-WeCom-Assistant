import type {YxxTimelineEvent} from '../../../../contracts/yxx_self_service_contracts.js';
import type {IconName} from '../components/Icon';
const eventLabels:Record<string,string>={REQUEST_ACCEPTED:'received',SUPPLEMENT_ACCEPTED:'eventSupplement',WAITING_FOR_DETAILS:'waiting',UNDER_REVIEW:'review',TICKET_CREATED:'eventCreated',TICKET_UPDATED:'eventUpdated',NOT_SERVICE:'notService',PROCESSING:'processing'};
const tiedStageOrder:ReadonlyMap<string,number>=new Map([['REQUEST_ACCEPTED',0],['TICKET_CREATED',1],['PROCESSING',2]]);
const closedOut:ReadonlySet<string>=new Set(['DISMISSED']);
const terminal:ReadonlySet<string>=new Set(['COMPLETED','RESOLVED','DISMISSED']);
export type TimelinePresentation={titleKey:string|null;summary:string;summaryKey?:string};
/** Titles use known external event kinds; the external safe summary remains the narrative. */
export function timelinePresentation(event:YxxTimelineEvent):TimelinePresentation{
 return {titleKey:Object.hasOwn(eventLabels,event.event_type)?eventLabels[event.event_type]??null:null,summary:event.summary};
}
/** Reporter-visible closure explanation. False report / test closures carry only the
 * generic status text, which the status badge already shows. Internal notes never reach H5. */
export function reporterClosureNote(text:string|null|undefined):string|null{
 return text&&text!=='已关闭'?text:null;
}
function dismissesReport(event:YxxTimelineEvent){return event.event_type==='TICKET_UPDATED'&&closedOut.has(event.ticket?.status??'');}
/**
 * Presentation for latest-first loaded events. A Ticket update into a closed-out status
 * reads as "report closed". The current reporter-visible note is bound only when the whole
 * history is loaded and the newest closure is the newest Ticket fact; otherwise, and for
 * every older closure, the neutral default is shown. A Ticket update leaving that status for an active
 * one directly after it, within the loaded facts, reads as "accepted again". Facts are not
 * reordered or invented; unloaded pages keep the generic presentation.
 */
export function timelinePresentations(events:readonly YxxTimelineEvent[],closureNote:string|null=null,complete=false):TimelinePresentation[]{
 const views=events.map(timelinePresentation),newestTicket=events.findIndex(event=>event.event_type.startsWith('TICKET_')),newest=complete&&newestTicket>=0&&dismissesReport(events[newestTicket] as YxxTimelineEvent)?newestTicket:-1;
 let previousDismissed=false;
 for(let index=events.length-1;index>=0;index--){
  const event=events[index];if(!event)continue;
  if(dismissesReport(event)){views[index]=index===newest&&closureNote?{titleKey:'eventDismissed',summary:closureNote}:{titleKey:'eventDismissed',summary:'',summaryKey:'eventDismissedDefault'};previousDismissed=true;continue;}
  if(previousDismissed&&event.event_type==='TICKET_UPDATED'&&event.ticket&&!terminal.has(event.ticket.status))views[index]={titleKey:'eventRestored',summary:''};
  previousDismissed=false;
 }
 return views;
}

// Display details come from this event's public snapshot, not the ticket's current state.
// Keep the protocol's summaries intact and omit only known boilerplate from the second line.
const ticketTitles=new Map([
 ['NEW','queued'],['OPEN','queued'],['QUEUED','queued'],['ACCEPTED','eventAssigned'],
 ['IN_PROGRESS','eventStarted'],['WAITING_REQUESTER','eventWaiting'],['WAITING_VENDOR','eventVendor'],
 ['RESOLVED','eventResolved'],['COMPLETED','eventCompleted'],['REOPENED','eventReopened']
]);
const standardSummaries=new Map([
 ['REQUEST_ACCEPTED','报修已收到'],['PROCESSING','报修正在处理中'],['TICKET_CREATED','工单已创建'],
 ['SUPPLEMENT_ACCEPTED','补充说明已收到'],['TICKET_UPDATED','工单状态已更新'],
 ['UNDER_REVIEW','正在人工审核'],['NOT_SERVICE','不属于报修范围']
]);
const completedPrefix='工作人员已完成本轮处理：';
const eventIcons:Readonly<Partial<Record<string,IconName>>>={
 eventSubmitted:'send',eventCreated:'receipt_long',eventRegistered:'edit_note',eventSupplement:'attach_file',
 eventAssigned:'person',eventStarted:'build',eventResumed:'play_arrow',eventInformation:'edit_note',
 eventWaiting:'chat',waiting:'chat',eventVendor:'schedule',queued:'schedule',eventResolved:'task_alt',
 eventCompleted:'check_circle',eventReopened:'replay',eventRestored:'refresh',review:'search'
};
export function timelineRows(events:readonly YxxTimelineEvent[],closureNote:string|null,complete:boolean){
 const views=timelinePresentations(events,closureNote,complete);
 const rows=events.map((event,index)=>{
  const view=views[index]??timelinePresentation(event);
  let titleKey=view.titleKey,summary=view.summary;
  if(titleKey==='received')titleKey='eventSubmitted';
  if(titleKey==='processing')titleKey='eventRegistered';
  if(titleKey==='eventUpdated'&&event.ticket){
   if(event.ticket.status==='IN_PROGRESS'&&summary==='已恢复处理'){titleKey='eventResumed';summary='';}
   else if(summary==='工单资料已更新'){titleKey='eventInformation';summary='';}
   else{
    titleKey=ticketTitles.get(event.ticket.status)??titleKey;
    if(titleKey==='eventCompleted'&&summary.startsWith(completedPrefix))summary=summary.slice(completedPrefix.length);
   }
  }
  if(titleKey!=='eventDismissed'&&summary===standardSummaries.get(event.event_type)&&view.summary===summary)summary='';
  return {event,titleKey,summary,summaryKey:view.summaryKey,icon:eventIcons[titleKey??'']??'info',round:0,supplement:0};
 });
 // A partial page has no reliable starting round. Label the result only once the
 // original creation and the explicit reopen transitions are in the loaded history.
 if(complete&&rows.some(row=>row.titleKey==='eventSubmitted')){
  let sequence=0;
  for(let i=rows.length-1;i>=0;i--){
   const row=rows[i];
   if(row?.titleKey==='eventSupplement')row.supplement=++sequence;
  }
 }
 if(complete&&rows.some(row=>row.titleKey==='eventReopened')){
  let round=0;
  for(let i=rows.length-1;i>=0;i--){
   const row=rows[i];if(!row)continue;
   if(row.titleKey==='eventCreated')round=1;
   if(row.titleKey==='eventReopened'&&round)round++;
   if(row.titleKey==='eventCompleted')row.round=round;
  }
 }
 return rows;
}
export function latestFirst(events:readonly YxxTimelineEvent[]):YxxTimelineEvent[]{
 const ordered=[...events].sort((left,right)=>Number(right.occurred_epoch_ms)-Number(left.occurred_epoch_ms));
 const stagesByTime=new Map<string,{index:number;event:YxxTimelineEvent;rank:number}[]>();
 for(const [index,event] of ordered.entries()){
  const rank=tiedStageOrder.get(event.event_type);if(rank===undefined)continue;
  const stages=stagesByTime.get(event.occurred_epoch_ms)??[];
  stages.push({index,event,rank});stagesByTime.set(event.occurred_epoch_ms,stages);
 }
 // API tie order serves the cursor, not these three display stages. Reorder only
 // their existing tied slots; other event kinds and equal-stage facts stay stable.
 for(const stages of stagesByTime.values()){
  const positions=stages.map(stage=>stage.index);
  stages.sort((left,right)=>right.rank-left.rank);
  for(const [index,stage] of stages.entries()){
   const position=positions[index];if(position!==undefined)ordered[position]=stage.event;
  }
 }
 return ordered;
}
