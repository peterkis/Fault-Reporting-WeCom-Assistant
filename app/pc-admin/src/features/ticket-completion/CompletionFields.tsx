import {Checkbox,Label,TextArea} from '@heroui/react';

type Values={process:string;summary:string;confirmed:boolean};
export function CompletionFields({value,disabled,update,transfer=false}:{
  value:Values;disabled:boolean;update:(patch:Partial<Values>)=>void;transfer?:boolean;
}){
  const id=transfer?'takeover-completion':'completion';
  return <>
    <Label htmlFor={id+'-process'}>内部处理过程</Label>
    <p id={id+'-process-audience'}>必填。仅信息科可见。</p>
    <TextArea id={id+'-process'} aria-describedby={id+'-process-audience'} maxLength={2000}
      disabled={disabled} value={value.process} onChange={event=>update({process:event.target.value})}/>
    <Label htmlFor={id+'-summary'}>报修人可见结果</Label>
    <p id={id+'-summary-audience'}>请填写处理结果。报修人可以看到这段内容。</p>
    <TextArea id={id+'-summary'} aria-describedby={id+'-summary-audience'} maxLength={500}
      disabled={disabled} value={value.summary} onChange={event=>update({summary:event.target.value,confirmed:false})}/>
    {transfer?<><p>对外结果预览</p><p data-takeover-completion-preview>{value.summary}</p></>:null}
    <Checkbox id={id+'-confirmed'} isSelected={value.confirmed} isDisabled={disabled||transfer&&!value.summary.trim()}
      onChange={confirmed=>update({confirmed})} className="completion-confirmation">
      <Checkbox.Content><Checkbox.Control><Checkbox.Indicator/></Checkbox.Control>我已确认上述结果可给报修人查看</Checkbox.Content>
    </Checkbox>
  </>;
}
