// The task (a to-do item): openSheet('list-task', { listId, itemId }). A full-height sheet on a phone (close left, star right),
// a centred modal on wide screens below 1000 px and from Today and Calendar. The Lists screen at 1000 px and up docks the same
// details as a pane instead (pane.ts). All of the behaviour is in TaskDetail.
import type { SheetProps } from '../../../sheets.ts';
import { TaskDetail } from './TaskDetail.tsx';

export default function TaskSheet({ close, ...props }: SheetProps) {
  return <TaskDetail variant="sheet" listId={String(props.listId)} itemId={String(props.itemId)} close={close} />;
}
