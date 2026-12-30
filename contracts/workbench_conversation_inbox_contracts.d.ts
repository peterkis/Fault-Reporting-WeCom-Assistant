import type {ConversationWorkspaceEntry,ConversationWorkspaceItem,ConversationWorkspaceDelivery} from './workbench_conversation_workspace_contracts.js';
import type {LocalDateTime} from './time_contracts.js';

export type ConversationInboxState='open'|'mine'|'unassigned'|'waiting_human'|'waiting_user'|'failed_delivery'|'ended';
export type ConversationInboxSource='all'|'group'|'direct';
export interface ConversationSourceBadge {kind:'group'|'direct'|'unknown';label:string;ref:string|null}
export interface ConversationChatContext {
  readonly participant_sex?:'MALE'|'FEMALE';
  readonly team_topic?:string;readonly team_taken?:boolean;
  contact_ref:string;topic_ref:string;department_label:string|null;
  /** Present only with include_waiting_since=true; absent in the legacy response shape. */
  readonly waiting_since?:LocalDateTime|null;
  original_source:ConversationSourceBadge;current_contact_channel:'group'|'direct';reply_channel_label:string;
}
export interface ConversationInboxEntry {
  readonly participant_sex?:'MALE'|'FEMALE';
  contact_ref:string;participant_label:string;department_label:string|null;anchor_session_id:string;
  matching_topic_count:number;latest_activity_at:string;
  /** Full visible-contact wait origin, present only with include_waiting_since=true. */
  readonly waiting_since?:LocalDateTime|null;
  last_item_preview:{item_id:string;text:string|null;sender_kind:string;visibility:string}|null;
  unread_count:number;source_badges:ConversationSourceBadge[];additional_source_count:number;
  assignment_summary:{kind:'UNASSIGNED'|'MINE'|'SINGLE'|'MIXED';label:string};has_delivery_exception:boolean;
}
export interface ConversationInboxPage {items:ConversationInboxEntry[];next_cursor:string|null}
export interface ConversationInboxSummary {
  readonly unassigned_contact_count:number;
  readonly my_unread_count:number;
  readonly as_of:LocalDateTime;
}
export type ConversationChatEntry=ConversationWorkspaceEntry&ConversationChatContext;
export interface ConversationRelatedPage {items:ConversationChatEntry[];next_cursor:string|null}
export interface ConversationChatItem extends ConversationWorkspaceItem {
  sender_label:string;sender_category:'USER'|'HUMAN'|'AUTOMATED_RULE'|'SYSTEM'|'INTERNAL_NOTE';
  communication_message_id:string|null;source_label:string;
  media_availability:'NOT_MEDIA'|'DOWNLOAD_AVAILABLE'|'UNAVAILABLE';
}
export interface ConversationChatItemPage {session_id:string;items:ConversationChatItem[];before_sequence:string|null;after_sequence:string|null;has_more:boolean}
export interface ConversationChatDeliveryPage {items:ConversationWorkspaceDelivery[];next_cursor:string|null}

export interface ContactChatItem extends ConversationChatItem {
  session_id:string;session_version:number;ticket_number:string|null;group_label:string|null;can_split:boolean;starts_topic:boolean;
}
export interface ContactTopic {item_id:string;occurred_at:string;preview:string|null}
export interface ContactChatPage {items:ContactChatItem[];topics:ContactTopic[];next_cursor:string|null;topics_enabled:boolean}
