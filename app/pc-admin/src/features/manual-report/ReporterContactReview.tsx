import {useLayoutEffect,useRef} from 'react';
import {Label,Radio,RadioGroup} from '@heroui/react';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ContactReview} from '../../contracts/workbench-reporter-selection-browser-contracts.mjs';
import './reporter-contact-review.css';

interface Props {
  review:ContactReview;
  value:ManualReportInput;
  disabled:boolean;
  onChange:(value:ContactReview)=>void;
}

export function ReporterContactReview({review,value,disabled,onChange}:Props){
  const panel=useRef<HTMLDivElement>(null);
  const {current}=review;
  useLayoutEffect(()=>{
    const target=panel.current;
    if(!target)return;
    const active=document.activeElement;
    if(active!==document.body&&!target.closest('form')?.contains(active))return;
    // The sticky action bar can cover a focused element's last row.
    if(document.hasFocus())target.focus({preventScroll:true});
    target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  },[current]);
  function choice(key:'phone'|'department',label:string,entered:string,latest:string|null){
    if(!review[key])return null;
    if(latest===null||entered.trim()===latest)return <div className="reporter-review-note">
      <strong>{label}</strong>
      <span>{latest?'与本次填写一致':'通讯录暂无号码，将保留本次填写'}</span>
      <bdi>{entered}</bdi>
    </div>;
    return <RadioGroup className="workbench-radio-group reporter-review-row" name={'manual-review-'+key}
      isDisabled={disabled} value={review[key]} onChange={next=>{
        if(next==='entered'||next==='latest')onChange({...review,[key]:next});
      }}>
      <Label>{label}</Label>
      <Radio value="entered" data-review-choice={key+'-entered'}><Radio.Content><Radio.Control><Radio.Indicator/></Radio.Control>
        <span>保留本次<bdi>{entered||'未填写'}</bdi></span>
      </Radio.Content></Radio>
      <Radio value="latest" data-review-choice={key+'-latest'}><Radio.Content><Radio.Control><Radio.Indicator/></Radio.Control>
        <span>采用通讯录<bdi>{latest}</bdi></span>
      </Radio.Content></Radio>
    </RadioGroup>;
  }
  return <div className="reporter-contact-review" data-reporter-contact-review="" ref={panel} tabIndex={-1}
    role="group" aria-label="确认报修人资料变化">
    <InlineAlert tone="warning">通讯录资料有更新，请确认本次报修使用的信息。</InlineAlert>
    {choice('department','报修人科室',value.department,current.department_name)}
    {choice('phone','联系方式',value.contact,current.phone)}
  </div>;
}
