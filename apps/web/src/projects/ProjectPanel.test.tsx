import type { Project } from '@roadmap/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ProjectPanel } from './ProjectPanel.tsx';

beforeEach(() => {
  // The files and notes sections ask for their lists; they never answer here.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const item = (over: Partial<Project> = {}): Project => ({
  id: 'p1',
  parentId: null,
  depth: 1,
  path: [],
  title: 'Launch site',
  description: '',
  status: 'not_started',
  startDate: null,
  endDate: null,
  milestones: [],
  tags: [],
  links: [],
  blockedBy: [],
  assigneeIds: [],
  rank: 1,
  priorityLabel: null,
  archived: false,
  version: 1,
  updatedAt: '2027-01-01T00:00:00.000Z',
  ...over,
});

function renderPanel(target: Project, role: 'admin' | 'contributor' = 'contributor', onToggleAssignee = vi.fn()) {
  const onAddToCalendar = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ProjectPanel
          roadmapId="r1"
          role={role}
          myId="me"
          item={target}
          byId={new Map([[target.id, target]])}
          listPath="/r/r1/projects"
          onClose={() => undefined}
          onReload={() => Promise.resolve(target)}
          members={[
            { userId: 'u1', name: 'Priya Shah', email: 'priya@example.com' },
            { userId: 'u2', name: 'Marco Diaz', email: 'marco@example.com' },
          ]}
          ownChange={undefined}
          onToggleAssignee={onToggleAssignee}
          onSetPriorityLabel={() => undefined}
          onDirtyChange={() => undefined}
          onAddToCalendar={onAddToCalendar}
          timeZone="UTC"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onAddToCalendar;
}

describe('ProjectPanel Add to calendar', () => {
  test('FR-4.5: the Actions menu and the panel offer "Add to calendar" only for items with a date or a milestone', () => {
    renderPanel(item());
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    cleanup();

    const onAddToCalendar = renderPanel(item({ startDate: '2027-03-03', endDate: '2027-04-28' }));
    const button = screen.getByRole('button', { name: 'Add to calendar' });
    // A link-styled button, under the dates.
    expect(button.className).toContain('btn-link');
    expect(screen.getByLabelText('End date').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText('Priority label').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.click(button);
    expect(onAddToCalendar).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }));
  });

  test('FR-4.5: a cancelled item\'s panel has no "Add to calendar"', () => {
    renderPanel(item({ status: 'cancelled', startDate: '2027-03-03', endDate: '2027-04-28' }));
    expect(screen.getByLabelText('End date')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
  });
});

describe('ProjectPanel add controls', () => {
  test('each list keeps its add controls folded behind a button; pressing it shows them and focuses the first field', () => {
    renderPanel(item(), 'admin');
    expect(screen.queryByLabelText('Add a tag')).toBeNull();
    expect(screen.queryByLabelText('Address')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a tag' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Add a tag'));
    expect(screen.queryByRole('button', { name: 'Add a tag' })).toBeNull();
    // The other lists stay folded.
    expect(screen.getByRole('button', { name: 'Add a link' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a milestone' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add an item this is blocked by' })).toBeTruthy();
  });

  test('a read-only panel offers no add buttons', () => {
    renderPanel(item());
    expect(screen.queryByRole('button', { name: 'Add a tag' })).toBeNull();
  });
});

describe('ProjectPanel list headings', () => {
  test('a heading folds its list, keeps a half-typed entry, and shows how many entries the list holds', () => {
    renderPanel(item({ tags: ['web', 'q1'] }), 'admin');
    const heading = screen.getByRole('button', { name: 'Tags' });
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(heading.textContent).toBe('Tags2');
    // The list's own name stays "Tags", without the count.
    expect(screen.getByRole('group', { name: 'Tags' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add a tag' }));
    fireEvent.change(screen.getByLabelText('Add a tag'), { target: { value: 'beta' } });
    fireEvent.click(heading);
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(heading.getAttribute('aria-controls')!)!.hidden).toBe(true);

    fireEvent.click(heading);
    expect(screen.getByLabelText<HTMLInputElement>('Add a tag').value).toBe('beta');
  });

  test('a folded list stays folded for the next item opened in this browser', () => {
    renderPanel(item(), 'admin');
    fireEvent.click(screen.getByRole('button', { name: 'Milestones' }));
    cleanup();
    renderPanel(item({ id: 'p2', title: 'Other' }), 'admin');
    expect(screen.getByRole('button', { name: 'Milestones' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Links' }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('ProjectPanel assignees', () => {
  test('the row lists assignees by name; "Change" opens a searchable member list and Escape closes only the list', () => {
    const onToggle = vi.fn();
    renderPanel(item({ assigneeIds: ['u1'] }), 'admin', onToggle);
    const group = screen.getByRole('group', { name: 'Assignees' });
    expect(group.textContent).toContain('Priya Shah');
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Change assignees' }));
    const search = screen.getByLabelText('Search members');
    expect(document.activeElement).toBe(search);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'marco' } });
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Marco Diaz'));
    expect(onToggle).toHaveBeenCalledWith('p1', 'u2', true);

    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByLabelText('Search members')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Launch site' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change assignees' }));
  });

  test('without the right to assign, the row shows the names and no button', () => {
    renderPanel(item());
    expect(screen.getByRole('group', { name: 'Assignees' }).textContent).toContain('Unassigned');
    expect(screen.queryByRole('button', { name: 'Change assignees' })).toBeNull();
  });
});

describe('ProjectPanel notes and files tabs', () => {
  test('Notes shows first; the Files tab swaps them, and arrow keys move between the tabs', () => {
    renderPanel(item());
    const notesTab = screen.getByRole('tab', { name: /^Notes/ });
    const filesTab = screen.getByRole('tab', { name: /^Files/ });
    expect(notesTab.getAttribute('aria-selected')).toBe('true');
    const panelOf = (tab: HTMLElement) => document.getElementById(tab.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(panelOf(notesTab).hidden).toBe(false);
    expect(panelOf(filesTab).hidden).toBe(true);

    fireEvent.click(filesTab);
    expect(filesTab.getAttribute('aria-selected')).toBe('true');
    expect(panelOf(notesTab).hidden).toBe(true);
    expect(panelOf(filesTab).hidden).toBe(false);

    fireEvent.keyDown(filesTab, { key: 'ArrowRight' });
    expect(notesTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(notesTab);
  });
});
