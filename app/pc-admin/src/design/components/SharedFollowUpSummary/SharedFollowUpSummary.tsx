import type {SharedFollowUpActive} from '../../../../../../contracts/workbench_follow_up_schedule_contracts';
import {Tag} from '../Tag/Tag';

interface Props {
  schedule: SharedFollowUpActive;
  surface: 'card' | 'list';
}

export function SharedFollowUpSummary({schedule, surface}: Props) {
  const status = schedule.is_due ? '已到期' : '已安排';
  const timeLabel = schedule.due_at + '（北京时间）';
  return (
    <p className={'shared-follow-up-summary' + (schedule.is_due ? ' is-due' : '')}
      data-tip={'共享跟进 · ' + status + ' · ' + timeLabel}>
      {surface === 'list'
        ? <Tag tone={schedule.is_due ? 'attention' : 'neutral'}>{status}</Tag>
        : <strong>{status}</strong>}
      <time dateTime={schedule.due_at.replace(' ', 'T') + '+08:00'}>{timeLabel}</time>
    </p>
  );
}
