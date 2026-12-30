import {Button} from '../../design/components/Button/Button';
import {GenderIcon} from '../../design/components/GenderIcon/GenderIcon';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import type {useReporterSelection} from './use-reporter-selection';

interface Props {
  reporter:ReturnType<typeof useReporterSelection>;
  disabled:boolean;
  restored?:boolean;
  aged?:boolean;
  admissionReady?:boolean;
}
export function ReporterSelectionNotice({aged,reporter,disabled,restored,admissionReady}:Props){
  const {manual,pick,status,verified}=reporter.state;
  const problem=!reporter.localPick&&(status==='failed'||status==='unbound');
  const hint=manual?'手填报修人，需人工联系；本次不会自动通知。'
    :reporter.localPick&&!verified?reporter.state.contactPending?'正在读取联系方式，可继续填写。'
      :status==='reading'?'正在核实企微，现在保存将仅电话联系。'
      :'仅电话联系，未关联企微。'
    :status==='reading'?'正在核实企微身份…'
    :problem?'身份未核实，请重新选择或改为手填。'
    :verified&&admissionReady===false?'当前不能关联受理，请改为手填或稍后重试。'
    :verified&&reporter.state.recovered?'保存前会重新核实身份和资料。'
    :verified&&reporter.localPick?verified.message_reachability==='REACHABLE'
      ?'已核实企微身份，可自动通知。':'已核实企微身份，需人工联系。'
    :verified?verified.message_reachability!=='REACHABLE'?'已核实，消息暂不可达，请人工联系。'
      :verified.phone_status==='AVAILABLE'||reporter.state.contactEdited?'已核实企微身份。':'已核实，请补充联系电话。'
    :restored?'先前选择需要重新核实，请重选或改为手填。'
    :'输入姓名、拼音或首字母，按科室选择报修人。';
  const actions=<span className="manual-reporter-actions">
    {problem?<Button type="button" size="sm" tone="ghost" isDisabled={disabled} data-action="reselect-manual-reporter"
      onPress={reporter.reselect}>重选</Button>:null}
    <Button type="button" size="sm" tone="ghost" data-action={manual?'manual-reporter-directory':'manual-reporter-fallback'}
      isDisabled={disabled} onPress={reporter.changeMode}>{manual?'从通讯录选择':'改为手填'}</Button>
  </span>;
  return <InlineAlert tone={problem?'warning':verified&&reporter.localPick&&!reporter.state.recovered&&admissionReady!==false?verified.message_reachability==='REACHABLE'?'success':'info':'neutral'} className="manual-report-audience" action={actions}>
    <span data-picked-reporter={pick?'true':undefined} data-reporter-state={manual?'manual':status}>
      {pick?<><span className="manual-picked-name">{pick.name}<GenderIcon gender={reporter.state.localSex??(verified?verified.sex:problem?null:pick.sex)}/></span> · {pick.department}　</>:null}{hint}
      {aged&&!manual?<small data-contact-aged> 通讯录数据较旧，请核对联系电话</small>:null}
      {verified?<time data-reporter-verification-time title={'核实时间 '+verified.verified_at}>
        {reporter.state.recovered?'上次核实 '+verified.verified_at.slice(5,16):verified.verified_at.slice(11,16)}
      </time>:null}
    </span>
  </InlineAlert>;
}
