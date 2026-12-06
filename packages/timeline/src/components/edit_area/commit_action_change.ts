import type { TimelineAction, TimelineRow } from '@xzdarcy/timeline-engine';

type ActionTimes = Pick<TimelineAction, 'start' | 'end'>;
type ActionChange = ActionTimes & { action: TimelineAction; row: TimelineRow };

export function commitActionChange(
  editorData: TimelineRow[],
  rowId: string,
  actionId: string,
  times: ActionTimes,
  onEnd: ((change: ActionChange) => void | boolean) | undefined,
  onChange: (data: TimelineRow[]) => void,
): boolean {
  const rowIndex = editorData.findIndex((row) => row.id === rowId);
  if (rowIndex === -1) return false;

  const row = editorData[rowIndex];
  const actionIndex = row.actions.findIndex((action) => action.id === actionId);
  if (actionIndex === -1) return false;

  const action = { ...row.actions[actionIndex], ...times };
  const actions = row.actions.slice();
  actions[actionIndex] = action;
  const nextRow = { ...row, actions };

  if (onEnd?.({ ...times, action, row: nextRow }) === false) return false;

  const nextData = editorData.slice();
  nextData[rowIndex] = nextRow;
  onChange(nextData);
  return true;
}
