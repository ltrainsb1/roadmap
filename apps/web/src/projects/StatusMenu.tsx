import { PROJECT_STATUSES, type Project, type ProjectStatus } from '@roadmap/shared';
import { Menu } from '../ui/Menu.tsx';
import { statusName } from './names.ts';

/** A status as its colour square and its name. The square is decoration: the name says the status. */
export function StatusLabel({ status }: { status: ProjectStatus }) {
  return (
    <span className="status-label">
      <span className={`status-square status-${status}`} aria-hidden="true" />
      {statusName(status)}
    </span>
  );
}

export const statusButtonId = (itemId: string) => `status-${itemId}`;

/** An item's status as a pill: a button that opens the five statuses when the person may change it, otherwise plain text. */
export function StatusMenu({ item, editable, onChange }: { item: Project; editable: boolean; onChange: (status: ProjectStatus) => void }) {
  if (!editable) return <StatusLabel status={item.status} />;
  return (
    <Menu
      label={`Status of ${item.title}: ${statusName(item.status)}`}
      buttonId={statusButtonId(item.id)}
      triggerClassName="pill-button"
      align="start"
      trigger={<StatusLabel status={item.status} />}
      items={PROJECT_STATUSES.map((status) => ({
        label: statusName(status),
        checked: status === item.status,
        onSelect: () => onChange(status),
      }))}
    />
  );
}
