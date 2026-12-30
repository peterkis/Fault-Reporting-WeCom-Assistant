import {useEffect,useRef} from 'react';
import {CircleCheck,ClipboardList} from 'lucide-react';
import {WorkbenchLink} from '../../app/WorkbenchLink';
import {statusLabels} from '../../api/client';
import {Button} from '../../design/components/Button/Button';
import type {ManualReportAdmissionResult,ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';

export type ContinueReport=(source:ManualReportInput['source'])=>void;

interface Props {
  result:ManualReportAdmissionResult;
  self?:boolean;
  onNext:ContinueReport;
}

/** Project only the acknowledged outcome. A review can coexist with a minimal
 * ticket and still takes precedence. These links only open existing records. */
export function ManualReportReceipt({result,self=false,onNext}:Props){
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(document.activeElement===document.body)panel.current?.focus();
  },[]);
  const {ticket,review}=result;
  const outcome=review?'review':ticket?(self?'started':'queued'):'saved';
  const title=review?'报修已登记，待复核':self?'已受理并开始处理':ticket?'报修已登记':'报修记录已保存';
  const target=review?'review/'+review.id:ticket?'ticket/'+ticket.id:'intake/'+result.intake_id;
  const label=review?'查看复核材料':ticket?'查看工单':'查看报修记录';
  const openFirst=Boolean(review||self);
  const open=<WorkbenchLink to={'/items/'+target} className="receipt-next" data-action="open-admitted-report"
    data-tone={openFirst?'primary':'secondary'}>{label}</WorkbenchLink>;
  const next=<Button type="button" data-action="next-manual-report" tone={openFirst?'secondary':'primary'}
    onPress={()=>onNext(result.source)}>继续代录下一条</Button>;
  return <div ref={panel} tabIndex={-1} data-manual-report-result data-outcome={outcome}
    className="manual-report-receipt" role="region" aria-label="报修受理结果">
    <h2>{review?<ClipboardList aria-hidden="true"/>:<CircleCheck aria-hidden="true"/>}{title}</h2>
    <p>{result.source==='ON_SITE'?'现场代录':'电话代录'} · 受理编号 <strong>{result.intake_no}</strong></p>
    {ticket?<p>工单 <strong>{ticket.number}</strong> · 登记时{statusLabels[ticket.status]}</p>:null}
    {review?<p>请继续人工复核。</p>:!ticket?<p>已保存原始情况，本次未生成工单。</p>:null}
    {result.replayed?<p>已核对原操作结果。以上为当时结果，当前进度请查看记录。</p>:null}
    {result.reporter_verification==='UNVERIFIED'?<p>请按本次联系方式联系报修人，不会自动发送消息。</p>
      :result.manual_contact_required?<p>已核实报修人身份，消息暂不可达，请人工联系。</p>:null}
    <div className="manual-report-controls">{openFirst?next:open}{openFirst?open:next}</div>
  </div>;
}
