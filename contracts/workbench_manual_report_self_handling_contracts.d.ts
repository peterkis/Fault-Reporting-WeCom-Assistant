import type {ManualReportCommand,ManualReportResult} from './workbench_manual_report_contracts.js';
import type {DirectoryManualReportCommand,VerifiedManualReportResult} from './workbench_reporter_candidates_contracts.js';

/** Hand-entry and verified directory admission use separate versioned inputs. */
export type ManualReportSelfHandlingCommand=ManualReportCommand&{readonly resolver_team_id:string};
export type DirectoryManualSelfHandlingCommand=DirectoryManualReportCommand&{readonly resolver_team_id:string};
export interface ManualReportSelfHandlingContext {
  readonly can_take_and_start:boolean;
  readonly resolver_teams:ReadonlyArray<{readonly id:string;readonly name:string}>;
  readonly manual_contact_required:true;
  readonly external_notification:false;
  readonly draft_recovery_enabled:boolean;
}
export type ManualReportSelfHandlingResult=Omit<ManualReportResult,'ticket'|'review'|'result_code'>&{
  readonly result_code:'TICKET_ELIGIBLE'|'SERVICE_REQUEST';
  readonly ticket:{readonly id:string;readonly number:string;readonly status:'IN_PROGRESS'};
  readonly review:null;
};
export type DirectoryManualSelfHandlingResult=Omit<VerifiedManualReportResult,'ticket'|'review'|'result_code'>
  & Pick<ManualReportSelfHandlingResult,'ticket'|'review'|'result_code'>;
export interface DirectoryManualReviewRequired {
  readonly ok:false;
  readonly error:{readonly code:'P2_016_SELF_HANDLING_REVIEW_REQUIRED';readonly retryable:false};
  readonly replayed:boolean;
}
