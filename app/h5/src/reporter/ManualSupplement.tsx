import '../components/voice-messages';
import {useEffect,useRef,useState} from 'react';
import {api,ApiError,authLost,isUnknownResult,jsonHeaders,request} from '../api/client';
import type {Bootstrap} from '../api/types';
import {record,InvalidResponse} from '../api/guards';
import {Button,Card,CardContent,CardHeader,CardTitle,FieldDescription,Textarea} from '../components/ui/primitives';
import {Icon} from '../components/Icon';
import {useTranslation} from '../i18n-react';
import {useMedia,useMediaBusy,useMediaError,useMediaItem,useMediaItemIds,type MediaController} from '../hooks/useMedia';
import type {ManualTicket} from './controller';
import './manual-supplement.css';

function Attachment({media,id,locked}:{media:MediaController;id:string;locked:boolean}){
 const item=useMediaItem(media,id),{t}=useTranslation();
 if(!item)return null;
 return <li>
  {item.kind==='IMAGE'&&item.url?<img alt={t('photoAlt')} src={item.url}/>:<Icon name={item.kind==='VIDEO'?'videocam':'audio_file'}/>}
  <div><span dir="auto">{item.name}</span><small>{item.status==='READY'?t('uploaded'):item.status==='ERROR'?t(item.failure.messageKey):t('uploading',{progress:item.progress})}</small></div>
  {item.status==='ERROR'?<Button size="sm" variant="outline" disabled={locked} onClick={()=>media.retry(id)}>{t('uploadRetry')}</Button>:null}
  <Button size="icon" variant="ghost" aria-label={t('remove')+' '+item.name} disabled={locked} onClick={()=>media.remove(id)}><Icon name="close"/></Button>
 </li>;
}

type Pending={schema_version:1;client_command_id:string;expected_ticket_version:number;text:string;media_refs:string[]};
type Props={ticket:ManualTicket;ticketRef:string};
function Form({session,path,ticket}:{session:Bootstrap;path:string;ticket:ManualTicket}){
 const {t}=useTranslation(),fileInput=useRef<HTMLInputElement>(null);
 const [text,setText]=useState(''),[status,setStatus]=useState(''),[checking,setChecking]=useState(false);
 const pending=useRef<Pending|null>(null),operation=useRef<AbortController|null>(null);
 const media=useMedia(session,()=>{},(input,csrf,signal)=>request(path+'/media/uploads',data=>{
  if(!record(data)||typeof data.media_ref!=='string'||!/^([0-9a-f-]{36})$/u.test(data.media_ref)||data.kind!==input.kind)throw new InvalidResponse();
  return {media_ref:data.media_ref,kind:input.kind};
 },{method:'POST',headers:{...jsonHeaders(csrf,input.client_command_id),'if-match':'"'+ticket.version+'"'},
  body:JSON.stringify({...input,expected_ticket_version:ticket.version}),signal:signal??null}));
 const ids=useMediaItemIds(media),uploading=useMediaBusy(media),error=useMediaError(media);
 const locked=checking||pending.current!==null;
 useEffect(()=>()=>operation.current?.abort(),[]);
 function done(){
  pending.current=null;setText('');media.clear(true);media.setError(null);setStatus('eventSupplement');
 }
 async function submit(checkOnly=false){
  if(operation.current||document.hidden||!session.can_supplement||session.read_only)return;
  const retrying=pending.current!==null;
  let input=pending.current;
  if(!input){
   if(checkOnly||media.getBusy()||!text.trim()&&!media.getItems().length)return;
   const refs=media.getItems().flatMap(item=>item.status==='READY'?[item.ref]:[]);
   if(refs.length!==media.getItems().length)return;
   input={schema_version:1,client_command_id:crypto.randomUUID(),expected_ticket_version:ticket.version,text:text.trim(),media_refs:refs};
   pending.current=input;
  }
  const id=input.client_command_id,controller=new AbortController();
  operation.current=controller;setChecking(true);setStatus(checkOnly?'pendingDescription':'submitting');
  try{
   const url=path+'/supplements';
   if(checkOnly){
    const committed=await request(url+'/'+id,value=>{
     if(!record(value)||value.client_command_id!==id||!['COMMITTED','UNKNOWN'].includes(String(value.state)))throw new InvalidResponse();
     return value.state==='COMMITTED';
    },{signal:controller.signal});
    if(committed)done();else setStatus('command:stillUnknown');
   }else{
    await request(url,value=>{
     if(!record(value)||value.ok!==true||value.client_command_id!==id||typeof value.replayed!=='boolean'
       ||typeof value.accepted_revision!=='string'||!/^([2-9]|[1-4]\d|50)$/u.test(value.accepted_revision))throw new InvalidResponse();
    },{method:'POST',headers:{...jsonHeaders(session.csrf_token,id),'if-match':'"'+input.expected_ticket_version+'"'},
      body:JSON.stringify(input),signal:controller.signal});
    done();
   }
  }catch(error){
   if(controller.signal.aborted)return;
   if(checkOnly||retrying||isUnknownResult(error))setStatus('command:unknownTitle');
   else{
    pending.current=null;
    setStatus(error instanceof ApiError&&error.status===409?'command:conflictDescription':'command:requestRejected');
   }
  }finally{
   if(operation.current===controller){operation.current=null;setChecking(false);}
  }
 }
 return <Card className="manual-supplement" aria-labelledby="manual-supplement-title">
  <CardHeader><CardTitle id="manual-supplement-title">{t('supplement')}</CardTitle><FieldDescription>{t('supplementHint')}</FieldDescription></CardHeader>
  <CardContent><form onSubmit={event=>{event.preventDefault();void submit();}}>
   <Textarea id="manual-supplement-text" rows={3} maxLength={2000} aria-label={t('textLabel')} value={text} disabled={locked}
    onChange={event=>{setText(event.target.value);setStatus('');}} placeholder={t('supplementPlaceholder')}/>
   {session.h5.can_upload?<input hidden id="manual-supplement-files" type="file" ref={fileInput} multiple disabled={locked}
    accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,audio/amr,audio/mpeg,audio/mp4,audio/wav,audio/webm,audio/ogg"
    onChange={event=>{
      const files=Array.from(event.target.files??[]);event.target.value='';media.setError(null);setStatus('');
      for(const file of files)void media.add(file,file.type.startsWith('image/')?'IMAGE':file.type.startsWith('audio/')?'VOICE':'VIDEO');
    }}/>:null}
   {ids.length?<ul>{ids.map(id=><Attachment key={id} media={media} id={id} locked={locked}/>)}</ul>:null}
   {error?<FieldDescription role="alert">{error}</FieldDescription>:null}
   <div className="manual-supplement-actions">
    {pending.current&&!checking?<Button variant="outline" onClick={()=>void submit(true)}>{t('command:checkOriginal')}</Button>
      :session.h5.can_upload?<Button id="manual-supplement-attach" variant="outline" disabled={locked} onClick={()=>fileInput.current?.click()}><Icon name="attach_file"/>{t('media')}</Button>:null}
    <Button id="manual-supplement-submit" type="submit" disabled={checking||uploading||!ids.length&&!text.trim()}>
      {pending.current&&!checking?t('retry'):t('sendSupplement')}</Button>
   </div>
   <div role="status" aria-live="polite">{status?t(status):null}</div>
  </form></CardContent>
 </Card>;
}

export default function ManualSupplement({ticket,ticketRef}:Props){
 const path='/manual-tickets/'+ticketRef;
 const [ready,setReady]=useState<{session:Bootstrap;version:number}|null>(null);
 useEffect(()=>{
  const controller=new AbortController(),signal=controller.signal;
  const clear=()=>{controller.abort();setReady(null);};
  authLost.addEventListener('lost',clear);
  if(!['RESOLVED','COMPLETED','DISMISSED'].includes(ticket.status)){
   void Promise.all([api.bootstrap(signal),request(path+'/supplements',value=>{
    if(!record(value)||typeof value.can_supplement!=='boolean'||value.ticket_version!==ticket.version)throw new InvalidResponse();
    return value.can_supplement;
   },{signal})]).then(([session,allowed])=>{
    if(!signal.aborted&&allowed&&session.can_supplement&&!session.read_only)setReady({session,version:ticket.version});
   }).catch(()=>{if(!signal.aborted)setReady(null);});
  }
  return()=>{controller.abort();authLost.removeEventListener('lost',clear);};
 },[path,ticket.version,ticket.status]);
 return ready&&ready.version===ticket.version?<Form key={ticket.version} ticket={ticket} path={path} session={ready.session}/>:null;
}
