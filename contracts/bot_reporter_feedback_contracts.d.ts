/** WBINT-T21 closed member feedback and independent browser recovery contracts. */
import type {YxxFeedbackInput,YxxFeedbackContext} from './yxx_self_service_feedback_contracts.js';
export type BotReporterFeedbackInput = YxxFeedbackInput;
export type BotReporterFeedbackContext = YxxFeedbackContext;
export interface BotReporterFeedbackBootstrap {
  schema_version: 1;
  write_enabled: boolean;
  csrf_token: string | null;
}
export interface BotReporterFeedbackRecovery {
  schema_version: 1;
  recovery_scope: string;
  raw_enabled: boolean;
}
export type BotReporterFeedbackResult = ReporterFeedbackResult;
export interface ReporterFeedbackResult {
  ok: true;
  replayed: boolean;
  public_ref: string;
  completed_round_ref: string;
  reopened_round_no: number;
  ticket: {ticket_no: string; status: 'REOPENED'; version: number};
}
export type BotReporterFeedbackReceipt = ReporterFeedbackReceipt;
export type ReporterFeedbackReceipt = {
  client_command_id: string;
  public_ref: string;
  state: 'UNKNOWN';
} | {
  client_command_id: string;
  public_ref: string;
  state: 'COMMITTED';
  result: ReporterFeedbackResult & {replayed: true};
};
