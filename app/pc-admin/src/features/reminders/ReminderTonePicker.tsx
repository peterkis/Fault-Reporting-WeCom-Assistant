import {ListBox} from '@heroui/react';
import {Play} from 'lucide-react';
import {WorkbenchSelect} from '../../app/WorkbenchSelect';
import {Button} from '../../design/components/Button/Button';

// Keep the switch payload readable by old clients. Only the two-digit id is stored.
export const TONE_KEY='wbint-reminder-tone-v1';
const tones=[
  {id:'01',label:'01 瓷光',load:()=>import('../../assets/01-Glaze.wav?inline')},
  {id:'02',label:'02 双漾',load:()=>import('../../assets/02-Ripple.wav?inline')},
  {id:'03',label:'03 木扣',load:()=>import('../../assets/03-Walnut.wav?inline')},
  {id:'04',label:'04 雾纱',load:()=>import('../../assets/04-Veil.wav?inline')},
  {id:'05',label:'05 回环',load:()=>import('../../assets/05-Orbit.wav?inline')},
] as const;
type Tone=typeof tones[number];
export type ToneId=Tone['id'];
const findTone=(value:string|null)=>tones.find(t=>t.id===value)??tones[1];
export function readTone():ToneId{
  try{return findTone(localStorage.getItem(TONE_KEY)).id;}catch{return '02';}
}

// Separate lazy JS chunks keep audio off the initial load and within the
// authenticated workbench asset allowlist. Failed decodes can be retried.
const buffers=new Map<ToneId,Promise<AudioBuffer>>();
export function loadTone(context:AudioContext,id:ToneId){
  const cached=buffers.get(id);
  if(cached)return cached;
  const loading=findTone(id).load().then(({default:url})=>{
    const bytes=Uint8Array.from(atob(url.slice(url.indexOf(',')+1)),c=>c.charCodeAt(0));
    return context.decodeAudioData(bytes.buffer);
  }).catch((error:unknown)=>{buffers.delete(id);throw error;});
  buffers.set(id,loading);
  return loading;
}

export function ReminderTonePicker({value,onChange,onPreview}:{value:ToneId;onChange:(id:ToneId)=>void;onPreview:()=>void}){
  return <div className="settings-sound">
    <WorkbenchSelect className="settings-tone" name="reminder-tone" aria-label="提示音" label="提示音"
      value={value} onChange={key=>onChange(findTone(key).id)}>
      {tones.map(({id,label})=><ListBox.Item key={id} id={id} textValue={label}>{label}<ListBox.ItemIndicator/></ListBox.Item>)}
    </WorkbenchSelect>
    <Button type="button" className="settings-test-sound" onClick={onPreview} tone="secondary"><Play size={14}/>试听</Button>
  </div>;
}
