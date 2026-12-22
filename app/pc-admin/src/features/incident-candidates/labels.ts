/**
 * Codex review (card 34C): service status values are shown in business Chinese, never as the raw enumeration. Every value has a
 * label (the records are exhaustive), and tests check each one.
 */
import type {IncidentDetail} from '../../../../../contracts/p2_012_contracts';
import type {CandidateReason} from './client';

export const incidentStatusLabels:Readonly<Record<IncidentDetail['status'],string>>={
  CONFIRMED_LOCAL:'已确认',CONFIRMED_BUILDING:'已确认',CONFIRMED_CAMPUS:'已确认',CONFIRMED_HOSPITAL_WIDE:'已确认',
  INVESTIGATING:'调查中',RESOLVED:'已解决',CLOSED:'已关闭',
};
export const incidentStatusLabel=(value:string)=>Object.hasOwn(incidentStatusLabels,value)?incidentStatusLabels[value as IncidentDetail['status']]:'状态代码：'+value;
export const incidentScopeLabels:Readonly<Record<IncidentDetail['confirmed_scope'],string>>={
  LOCAL:'局部',BUILDING:'楼宇',CAMPUS:'院区',HOSPITAL_WIDE:'全院',
};
export const incidentReasonLabels:Readonly<Record<CandidateReason,string>>={
  OPERATOR_REVIEWED:'已由工作人员核对',CONFIRMED_SHARED_FAULT:'确认共同故障',INCORRECT_ASSOCIATION:'来源关联不正确',
  RECOVERY_CONFIRMED:'已确认恢复',SUBSCRIPTION_REQUEST:'通知订阅调整',SCOPE_CORRECTION:'纠正影响范围',
  MAINTENANCE_EXPIRED:'维护期限已到',WORKBENCH_CONFIRMED:'已在工作台确认',
};
const symptomLabels:Readonly<Record<string,string>>={
  LOGIN_FAILURE:'登录失败',AUTH_LOGIN_FAILED:'登录失败',SERVICE_UNAVAILABLE:'服务不可用',
  AVAILABILITY_INTERMITTENT:'间歇性可用',PERFORMANCE_SLOW:'响应慢',PERFORMANCE_HANG_SPINNING:'卡住或持续转圈',
  STABILITY_FLASH_EXIT:'闪退',STABILITY_BLACK_SCREEN:'黑屏',AUTH_ACCOUNT_LOCKED:'账号锁定',AUTH_PERMISSION_DENIED:'权限不足',
  PRINT_NO_OUTPUT:'无打印输出',PRINT_JAM:'卡纸或进纸失败',NETWORK_DISCONNECTED:'网络不通',UNKNOWN:'现象尚未识别',
};
export const incidentSymptomLabel=(value:string)=>Object.hasOwn(symptomLabels,value)?symptomLabels[value]:'现象待识别（详见候选诊断）';
export const incidentServiceLabel=(value:string)=>value==='HIS'?'医院信息系统':'服务待识别（详见候选诊断）';
export function incidentWindowLabel(milliseconds:number|null):string{
  if(milliseconds===null)return '不可用（来源未提供或当前权限不可见）';
  if(milliseconds>0&&milliseconds%60000===0)return milliseconds/60000+' 分钟';
  if(milliseconds>0&&milliseconds%1000===0)return milliseconds/1000+' 秒';
  return milliseconds+' 毫秒';
}
export const manualReviewStatusLabels:Readonly<Record<'PENDING'|'RESOLVED'|'CANCELLED',string>>={
  PENDING:'待复核',RESOLVED:'已处理',CANCELLED:'已取消',
};

export const subscriptionStatusLabels:Readonly<Record<'PENDING_DESTINATION'|'ACTIVE'|'PAUSED'|'ENDED',string>>={PENDING_DESTINATION:'待配置通知渠道',ACTIVE:'订阅已启用',PAUSED:'已暂停',ENDED:'已结束'};
export const impactLabels:Readonly<Record<'UNKNOWN'|'IMPACTED'|'RECOVERED',string>>={UNKNOWN:'影响未确认',IMPACTED:'受影响',RECOVERED:'已恢复'};
export const linkStateLabels:Readonly<Record<'CANDIDATE'|'LINKED'|'UNLINKED'|'REJECTED',string>>={CANDIDATE:'待确认关联',LINKED:'已关联',UNLINKED:'已取消关联',REJECTED:'已排除'};
export const sendEffectLabels:Readonly<Record<'NOT_ATTEMPTED'|'ACKNOWLEDGED'|'UNKNOWN',string>>={NOT_ATTEMPTED:'尚未发送',ACKNOWLEDGED:'渠道已确认收到',UNKNOWN:'发送结果未确认'};
export function label<K extends string>(labels:Readonly<Record<K,string>>,value:K):string{return labels[value]??'状态未知';}
