import type { Locator, Page } from '@playwright/test';
import { apiAs, expectNoA11yViolations, openProject, projectRow, seedProject, useCspGuard } from './helpers.ts';
import { expect, joinByApi, test } from './fixtures.ts';

useCspGuard();

const panelOf = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const projectUrl = (roadmapId: string, projectId: string) => `/r/${roadmapId}/projects/${projectId}`;

/** The Assignees row lists names only; its member list opens with "Change assignees". */
async function openAssignees(group: Locator): Promise<Locator> {
  await group.getByRole('button', { name: 'Change assignees', exact: true }).click();
  return group;
}

test('FR-1.4: an Admin opens an item, changes title, description, status and dates, saves, and the row and a reload show them', async ({ page, browser, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const admin = await joinByApi(browser, call, id, 'admin', 'chief');
  const itemId = await seedProject(call, id, 'Launch site');

  const p = admin.page;
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(`/r/${id}/projects`);
  await openProject(p, 'Launch site');
  const panel = panelOf(p, 'Launch site');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Project', { exact: true })).toBeVisible();

  // Focus moves into the panel when it opens.
  await expect(panel.getByRole('heading', { name: 'Launch site', level: 2 })).toBeFocused();

  await panel.getByLabel('Title', { exact: true }).fill('Launch the new site');
  await panel.getByLabel('Description', { exact: true }).fill('Move every page to the new design.');
  await panel.getByLabel('Status', { exact: true }).selectOption({ label: 'In progress' });
  await panel.getByLabel('Start date', { exact: true }).fill('2027-03-03');
  await panel.getByLabel('End date', { exact: true }).fill('2027-04-28');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(panelOf(p, 'Launch the new site').getByRole('status')).toHaveText('Saved.');
  const row = projectRow(p, 'Launch the new site');
  await expect(row).toContainText('In progress');
  await expect(row).toContainText('3 Mar to 28 Apr 2027');

  await p.reload();
  const again = panelOf(p, 'Launch the new site');
  await expect(again.getByLabel('Title', { exact: true })).toHaveValue('Launch the new site');
  await expect(again.getByLabel('Description', { exact: true })).toHaveValue('Move every page to the new design.');
  await expect(again.getByLabel('Status', { exact: true })).toHaveValue('in_progress');
  await expect(again.getByLabel('Start date', { exact: true })).toHaveValue('2027-03-03');
  await expect(again.getByLabel('End date', { exact: true })).toHaveValue('2027-04-28');

  // Clearing a date saves as no date.
  await again.getByLabel('End date', { exact: true }).fill('');
  await again.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(again.getByRole('status')).toHaveText('Saved.');
  await expect(projectRow(p, 'Launch the new site')).toContainText('From 3 Mar 2027');
  expect(itemId).toBeTruthy();
  await admin.context.close();
});

test('the status pill in the row changes status without opening the panel', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  await seedProject(call, id, 'Write copy');
  await page.goto(`/r/${id}/projects`);

  const pill = page.getByRole('button', { name: /^Status of Write copy/ });
  await expect(pill).toContainText('Not started');
  await expect(pill).toHaveAttribute('aria-haspopup', 'menu');
  await pill.click();
  await expect(page.getByRole('menuitemradio')).toHaveText(['Not started', 'In progress', 'Blocked', 'Done', 'Cancelled']);
  await expect(page.getByRole('menuitemradio', { name: 'Not started' })).toBeChecked();
  await expect(page.getByRole('menuitemradio', { name: 'Not started' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');

  await expect(projectRow(page, 'Write copy')).toContainText('Blocked');
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('region')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Status of Write copy/ })).toBeFocused();

  await page.reload();
  await expect(projectRow(page, 'Write copy')).toContainText('Blocked');
  await page.getByRole('button', { name: /^Status of Write copy/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Blocked' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('Review focus 1: when someone else saved first, Save shows the conflict message, and Reload brings in their change', async ({ page, browser, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const other = await joinByApi(browser, call, id, 'admin', 'rival');
  const itemId = await seedProject(call, id, 'Original');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Original');
  await expect(panel).toBeVisible();

  // Someone else saves first.
  const theirs = await apiAs(other.page);
  await theirs('PATCH', `/api/roadmaps/${id}/projects/${itemId}`, { version: 1, title: 'Their title', status: 'done' });

  await panel.getByLabel('Title', { exact: true }).fill('My title');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Someone else changed this at the same time. Reload and try again.');
  await expect(alert).toBeFocused();
  await expect(panel.getByLabel('Title', { exact: true })).toHaveValue('My title');

  await alert.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(panelOf(page, 'Their title')).toBeVisible();
  await expect(panelOf(page, 'Their title').getByLabel('Title', { exact: true })).toHaveValue('Their title');
  await expect(panelOf(page, 'Their title').getByLabel('Status', { exact: true })).toHaveValue('done');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(panelOf(page, 'Their title').getByLabel('Title', { exact: true })).toBeFocused();

  // The reloaded form saves.
  await panelOf(page, 'Their title').getByLabel('Title', { exact: true }).fill('Merged title');
  await panelOf(page, 'Their title').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panelOf(page, 'Merged title').getByRole('status')).toHaveText('Saved.');
  await other.context.close();
});

test('Review focus 4: an end date before the start date shows "The end date is before the start date." under End date', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Season');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Season');

  await panel.getByLabel('Start date', { exact: true }).fill('2027-05-10');
  await panel.getByLabel('End date', { exact: true }).fill('2027-05-01');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  const end = panel.getByLabel('End date', { exact: true });
  await expect(panel.getByText('The end date is before the start date.', { exact: true })).toBeVisible();
  await expect(end).toBeFocused();
  await expect(end).toHaveAttribute('aria-invalid', 'true');
  await expect(end).toHaveAccessibleDescription('The end date is before the start date.');
  await expect(panel.getByRole('status')).toHaveText('');

  // Nothing was sent: the stored item still has no dates.
  const stored = await call<{ items: { id: string; startDate: string | null }[] }>('GET', `/api/roadmaps/${id}/projects`);
  expect(stored.items.find((i) => i.id === itemId)?.startDate).toBeNull();

  // When the server says the same, the same message shows under End date.
  await end.fill('2027-05-20');
  await page.route('**/api/roadmaps/*/projects/*', (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 422, json: { error: 'date_order' } }) : route.continue(),
  );
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByText('The end date is before the start date.', { exact: true })).toBeVisible();
  await expect(end).toBeFocused();
  await page.unroute('**/api/roadmaps/*/projects/*');

  await end.fill('2027-05-20');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Saved.');
  await expect(panel.getByText('The end date is before the start date.')).toHaveCount(0);
});

test('an empty title shows "Enter a title." under Title and sends nothing', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Keep me');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Keep me');
  const title = panel.getByLabel('Title', { exact: true });
  await title.fill('   ');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByText('Enter a title.', { exact: true })).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(projectRow(page, 'Keep me')).toBeVisible();
});

test('a child outside its parent\'s dates saves and shows "Dates fall outside {parent}\'s dates." and the row shows the warning icon', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const parent = await seedProject(call, id, 'Season');
  const child = await seedProject(call, id, 'Opening night', parent);
  await call('PATCH', `/api/roadmaps/${id}/projects/${parent}`, { version: 1, startDate: '2027-03-01', endDate: '2027-03-31' });
  await page.goto(projectUrl(id, child));
  const panel = panelOf(page, 'Opening night');
  await expect(panel.getByText('Sub-project in Season', { exact: true })).toBeVisible();
  await expect(panel.getByText(/fall outside/)).toHaveCount(0);

  await panel.getByLabel('Start date', { exact: true }).fill('2027-04-02');
  await panel.getByLabel('End date', { exact: true }).fill('2027-04-03');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Saved.');
  await expect(panel.getByText("Dates fall outside Season's dates.", { exact: true })).toBeVisible();
  await expect(projectRow(page, 'Opening night').getByRole('img', { name: 'Has warnings' })).toBeVisible();
});

test('a Contributor who is not assigned sees the fields read-only with the explanation, and one who is assigned can save', async ({ browser, call, roadmap }) => {
  const id = roadmap.id;
  const guest = await joinByApi(browser, call, id, 'contributor', 'helper2');
  const mine = await seedProject(call, id, 'Mine');
  const theirs = await seedProject(call, id, 'Theirs');
  const helper = (await call<{ members: { userId: string; email: string }[] }>('GET', `/api/roadmaps/${id}/members`)).members.find((m) => m.email === guest.user.email)!;

  const p = guest.page;
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(projectUrl(id, theirs));
  const readOnly = panelOf(p, 'Theirs');
  await expect(readOnly.getByText('Only people assigned to this item, Owners and Admins can change it.', { exact: true })).toBeVisible();
  for (const label of ['Title', 'Description', 'Status', 'Start date', 'End date']) {
    await expect(readOnly.getByLabel(label, { exact: true })).not.toBeEditable();
  }
  await expect(readOnly.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  // A Contributor who may not edit sees the status pill as plain text.
  await expect(p.getByRole('button', { name: /^Status of Theirs/ })).toHaveCount(0);
  await expect(projectRow(p, 'Theirs')).toContainText('Not started');
  await expectNoA11yViolations(p);

  await call('PUT', `/api/roadmaps/${id}/projects/${mine}/assignees`, { userIds: [helper.userId] });
  await p.goto(projectUrl(id, mine));
  const editable = panelOf(p, 'Mine');
  await expect(editable.getByText('Only people assigned to this item, Owners and Admins can change it.')).toHaveCount(0);
  await editable.getByLabel('Title', { exact: true }).fill('Mine, renamed');
  await editable.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panelOf(p, 'Mine, renamed').getByRole('status')).toHaveText('Saved.');
  await expect(projectRow(p, 'Mine, renamed')).toBeVisible();

  // The assigned Contributor changes status from the row, too, once the window over the list is closed.
  await panelOf(p, 'Mine, renamed').getByRole('button', { name: 'Close', exact: true }).click();
  await p.getByRole('button', { name: /^Status of Mine, renamed/ }).click();
  await p.getByRole('menuitemradio', { name: 'Done' }).click();
  await expect(projectRow(p, 'Mine, renamed')).toContainText('Done');
  await guest.context.close();
});

test('the status pill reports a stale version with the conflict message and refreshes the list', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Moving');
  await page.goto(`/r/${id}/projects`);
  await expect(projectRow(page, 'Moving')).toBeVisible();
  await call('PATCH', `/api/roadmaps/${id}/projects/${itemId}`, { version: 1, title: 'Moved' });

  await page.getByRole('button', { name: /^Status of Moving/ }).click();
  await page.getByRole('menuitemradio', { name: 'Done' }).click();
  await expect(page.getByRole('alert')).toContainText('Someone else changed this at the same time. Reload and try again.');
  await expect(projectRow(page, 'Moved')).toBeVisible();
  await expect(projectRow(page, 'Moved')).toContainText('Not started');
});

test('the panel opens in a window over the list at 1280 px, and full screen with "Back to projects" at 375 px', async ({ page, call, roadmap }) => {
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await seedProject(call, id, 'Beta');

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(projectUrl(id, itemId));
  const window = page.getByRole('dialog', { name: 'Alpha', exact: true });
  const panel = panelOf(page, 'Alpha');
  await expect(window).toBeVisible();
  await expect(panel).toBeVisible();
  // Notes and files sit in their own column beside the details.
  const [details, side] = [(await panel.getByLabel('Title', { exact: true }).boundingBox())!, (await panel.getByRole('tablist').boundingBox())!];
  expect(side.x).toBeGreaterThanOrEqual(details.x + details.width - 1);
  await expect(page.getByRole('link', { name: 'Back to projects', exact: true })).toBeHidden();

  await page.setViewportSize({ width: 375, height: 667 });
  await expect(panel).toBeVisible();
  const narrow = (await window.boundingBox())!;
  expect(narrow.x).toBeGreaterThanOrEqual(0);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expectNoA11yViolations(page);

  await page.getByRole('link', { name: 'Back to projects', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('region')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toBeFocused();
});

test('opening the panel\'s address directly shows the item, and an unknown id says the item no longer exists', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const parent = await seedProject(call, id, 'Alpha');
  const child = await seedProject(call, id, 'Beta', parent);

  await page.goto(projectUrl(id, child));
  await expect(panelOf(page, 'Beta')).toBeVisible();
  await expect(panelOf(page, 'Beta').getByText('Sub-project in Alpha', { exact: true })).toBeVisible();
  await expect(projectRow(page, 'Alpha')).toBeVisible();
  // The open item's title in the list is marked as the current one.
  await expect(page.getByRole('link', { name: 'Beta', exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).not.toHaveAttribute('aria-current', /.*/);

  await page.goto(projectUrl(id, 'nope'));
  await expect(page.getByText("This item no longer exists, or you don't have access to it.", { exact: true })).toBeVisible();
  await expect(projectRow(page, 'Alpha')).toBeVisible();
  await page.getByRole('link', { name: 'Back to projects', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByText("This item no longer exists, or you don't have access to it.")).toHaveCount(0);
});

test('saving an item that another session deleted explains it and shows the missing-item panel', async ({ page, browser, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const other = await joinByApi(browser, call, id, 'admin', 'remover');
  const itemId = await seedProject(call, id, 'Doomed draft');
  await seedProject(call, id, 'Survivor');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Doomed draft');
  await panel.getByLabel('Description', { exact: true }).fill('Typed before it went');

  // A second session deletes it; this page has not refetched.
  await (await apiAs(other.page))('DELETE', `/api/roadmaps/${id}/projects/${itemId}`);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText("This item no longer exists, or you don't have access to it.", { exact: true })).toBeVisible();
  await expect(projectRow(page, 'Doomed draft')).toHaveCount(0);
  await expect(projectRow(page, 'Survivor')).toBeVisible();
  await expect(page.getByText('Something went wrong. Try again.')).toHaveCount(0);
  await other.context.close();
});

test('saving after being unassigned explains it', async ({ browser, call, roadmap }) => {
  const id = roadmap.id;
  const guest = await joinByApi(browser, call, id, 'contributor', 'dropped');
  const itemId = await seedProject(call, id, 'Was mine');
  const helper = (await call<{ members: { userId: string; email: string }[] }>('GET', `/api/roadmaps/${id}/members`)).members.find((m) => m.email === guest.user.email)!;
  await call('PUT', `/api/roadmaps/${id}/projects/${itemId}/assignees`, { userIds: [helper.userId] });

  const p = guest.page;
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(projectUrl(id, itemId));
  const panel = panelOf(p, 'Was mine');
  await panel.getByLabel('Description', { exact: true }).fill('My unsaved notes');

  // An Admin unassigns them; their page has not refetched.
  await call('PUT', `/api/roadmaps/${id}/projects/${itemId}/assignees`, { userIds: [] });
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveText('Only people assigned to this item, Owners and Admins can change it.');
  // The form turns read-only once the list is refetched, and what they typed is still there to copy.
  await expect(panel.getByLabel('Description', { exact: true })).not.toBeEditable();
  await expect(panel.getByLabel('Description', { exact: true })).toHaveValue('My unsaved notes');
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await guest.context.close();
});

test('focus moves into the panel and back to the row on Close and on Escape; the panel passes axe', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await seedProject(call, id, 'Beta');
  await page.goto(`/r/${id}/projects`);

  await openProject(page, 'Alpha');
  const panel = panelOf(page, 'Alpha');
  await expect(panel.getByRole('heading', { name: 'Alpha', level: 2 })).toBeFocused();
  await expectNoA11yViolations(page);

  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toBeFocused();

  await openProject(page, 'Alpha');
  await expect(panelOf(page, 'Alpha')).toBeVisible();
  await page.getByLabel('Description', { exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toBeFocused();

  // The Next arrow moves into the following item's panel, with its own values.
  await openProject(page, 'Alpha');
  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(panelOf(page, 'Beta').getByRole('heading', { name: 'Beta', level: 2 })).toBeFocused();

  // If the row is gone when the panel closes, focus goes to the page heading.
  await page.goto(projectUrl(id, itemId));
  await expect(panelOf(page, 'Alpha')).toBeVisible();
  await call('POST', `/api/roadmaps/${id}/projects/${itemId}/archive`);
  const refetched = page.waitForResponse((r) => r.url().endsWith(`/api/roadmaps/${id}/projects`) && r.request().method() === 'GET');
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await refetched;
  await expect(projectRow(page, 'Alpha')).toHaveCount(0);
  await panelOf(page, 'Alpha').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeFocused();
});

test('a background refetch does not wipe what is typed in the panel', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  await panel.getByLabel('Description', { exact: true }).fill('Half written');

  await call('PATCH', `/api/roadmaps/${id}/projects/${itemId}`, { version: 1, status: 'done' });
  const refetched = page.waitForResponse((r) => r.url().includes(`/api/roadmaps/${id}/projects`) && r.request().method() === 'GET');
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await refetched;
  await expect(projectRow(page, 'Alpha')).toContainText('Done');
  await expect(panel.getByLabel('Description', { exact: true })).toHaveValue('Half written');
  await expect(panel.getByLabel('Status', { exact: true })).toHaveValue('not_started');

  // A change made elsewhere is not adopted: Save reports the conflict instead of overwriting it.
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Someone else changed this at the same time. Reload and try again.');
  const stored = await call<{ items: { id: string; status: string; description: string }[] }>('GET', `/api/roadmaps/${id}/projects`);
  expect(stored.items.find((i) => i.id === itemId)).toMatchObject({ status: 'done', description: '' });
});

test('the arrows at the top of the window, and K and J, open the item before and after this one, in the order of the list', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const first = await seedProject(call, id, 'Alpha');
  await seedProject(call, id, 'Alpha child', first);
  await seedProject(call, id, 'Beta');
  await page.goto(projectUrl(id, first));
  const window = page.getByRole('dialog', { name: 'Alpha', exact: true });
  await expect(window.getByText('1 of 3', { exact: true })).toBeVisible();
  // The first item has nothing before it.
  await expect(page.getByRole('button', { name: 'Previous project', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(panelOf(page, 'Alpha child').getByRole('heading', { name: 'Alpha child', level: 2 })).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Alpha child', exact: true }).getByText('2 of 3', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(panelOf(page, 'Beta')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next project', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Previous project', exact: true }).click();
  await expect(panelOf(page, 'Alpha child')).toBeVisible();
  await expectNoA11yViolations(page);

  // K and J do the same from the window, but stay letters in a field.
  await page.keyboard.press('k');
  await expect(panelOf(page, 'Alpha').getByRole('heading', { name: 'Alpha', level: 2 })).toBeFocused();
  await page.keyboard.press('j');
  await expect(panelOf(page, 'Alpha child')).toBeVisible();
  const title = panelOf(page, 'Alpha child').getByLabel('Title', { exact: true });
  await title.press('End');
  await title.press('j');
  await expect(title).toHaveValue('Alpha childj');
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  await expect(panelOf(page, 'Alpha child')).toBeVisible();
});

test('a list heading folds its list, shows a count, and the list stays folded for the next item and after a reload', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const first = await seedProject(call, id, 'Alpha');
  await call('PATCH', `/api/roadmaps/${id}/projects/${first}`, { version: 1, tags: ['web', 'q1'] });
  await seedProject(call, id, 'Beta');
  await page.goto(projectUrl(id, first));
  const panel = panelOf(page, 'Alpha');
  const tags = panel.getByRole('button', { name: 'Tags', exact: true });
  await expect(tags).toHaveAttribute('aria-expanded', 'true');
  await expect(tags).toContainText('2');
  await expect(panel.getByText('web', { exact: true })).toBeVisible();

  // A half-typed tag survives folding.
  await panel.getByRole('button', { name: 'Add a tag', exact: true }).click();
  await panel.getByLabel('Add a tag', { exact: true }).fill('beta');
  await tags.click();
  await expect(tags).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByText('web', { exact: true })).toBeHidden();
  await expect(tags).toBeFocused();
  await expectNoA11yViolations(page);
  await page.keyboard.press('Enter');
  await expect(tags).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByLabel('Add a tag', { exact: true })).toHaveValue('beta');
  await panel.getByLabel('Add a tag', { exact: true }).fill('');
  await tags.click();
  await expect(tags).toHaveAttribute('aria-expanded', 'false');

  // The next item opens with Tags folded, and so does the page after a reload.
  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(panelOf(page, 'Beta').getByRole('button', { name: 'Tags', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(panelOf(page, 'Beta').getByRole('button', { name: 'Links', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(panelOf(page, 'Beta').getByRole('button', { name: 'Tags', exact: true })).toHaveAttribute('aria-expanded', 'false');
});

test('unsaved edits are not thrown away silently: Escape, Close, Back to projects and the Next arrow ask first', async ({ page, call, roadmap }) => {
  // A long walk through one panel: slow, so a timeout under load names its step instead of the test's budget.
  test.slow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await seedProject(call, id, 'Beta');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  const description = panel.getByLabel('Description', { exact: true });
  const dialog = page.getByRole('dialog', { name: 'Discard your unsaved changes to Alpha?' });

  // A clean form closes at once. Escape is heard inside the panel, where opening it puts focus.
  await expect(panel.getByRole('heading', { name: 'Alpha', level: 2 })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(dialog).toHaveCount(0);

  await openProject(page, 'Alpha');
  await description.fill('Draft');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expectNoA11yViolations(page);
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(projectUrl(id, itemId));
  await expect(description).toHaveValue('Draft');
  await expect(description).toBeFocused();

  // The same question from Close and from the Next arrow.
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page).toHaveURL(projectUrl(id, itemId));
  await expect(description).toHaveValue('Draft');

  // Discard goes where the person was going.
  await page.getByRole('button', { name: 'Next project', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(panelOf(page, 'Beta')).toBeVisible();
  await expect(panelOf(page, 'Beta').getByLabel('Description', { exact: true })).toHaveValue('');

  // Discard on Escape closes the panel and returns focus to the row.
  await panelOf(page, 'Beta').getByLabel('Description', { exact: true }).fill('More');
  await page.keyboard.press('Escape');
  const betaDialog = page.getByRole('dialog', { name: 'Discard your unsaved changes to Beta?' });
  await expect(betaDialog).toBeVisible();
  await betaDialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('link', { name: 'Beta', exact: true })).toBeFocused();

  // A saved form is clean again.
  await openProject(page, 'Alpha');
  await panelOf(page, 'Alpha').getByLabel('Description', { exact: true }).fill('Kept');
  await panelOf(page, 'Alpha').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panelOf(page, 'Alpha').getByRole('status')).toHaveText('Saved.');
  await panelOf(page, 'Alpha').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
});

test('Back to projects asks before discarding unsaved edits at 375 px', async ({ page, call, roadmap }) => {
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(projectUrl(id, itemId));
  await panelOf(page, 'Alpha').getByLabel('Description', { exact: true }).fill('Draft');
  await page.getByRole('link', { name: 'Back to projects', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard your unsaved changes to Alpha?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page).toHaveURL(projectUrl(id, itemId));
  await page.getByRole('link', { name: 'Back to projects', exact: true }).click();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
  await expect(page.getByRole('link', { name: 'Alpha', exact: true })).toBeFocused();
});

test('New project is the primary button until an editable panel opens, then Save is', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(`/r/${id}/projects`);
  const add = page.getByRole('button', { name: 'New project' });
  await expect(add).toHaveClass(/btn-primary/);

  await openProject(page, 'Alpha');
  await expect(add).toHaveClass(/btn-secondary/);
  await expect(panelOf(page, 'Alpha').getByRole('button', { name: 'Save', exact: true })).toHaveClass(/btn-primary/);

  await page.keyboard.press('Escape');
  await expect(add).toHaveClass(/btn-primary/);
  expect(itemId).toBeTruthy();
});

test("a priority label change in the panel does not hide another session's edit", async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  await panel.getByLabel('Title', { exact: true }).fill('Alpha, mine');

  // Another session edits the description, and a refetch brings it into the list.
  await call('PATCH', `/api/roadmaps/${id}/projects/${itemId}`, { version: 1, description: 'Theirs' });
  const refetched = page.waitForResponse((r) => r.url().endsWith(`/api/roadmaps/${id}/projects`) && r.request().method() === 'GET');
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await refetched;

  await panel.getByLabel('Priority label', { exact: true }).selectOption('P2');
  await expect(projectRow(page, 'Alpha')).toContainText('P2');
  // The form never saw their change, so it keeps its own version.
  await expect(panel.getByLabel('Description', { exact: true })).toHaveValue('');

  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Someone else changed this at the same time. Reload and try again.');
  const stored = await call<{ items: { id: string; title: string; description: string; priorityLabel: string | null }[] }>('GET', `/api/roadmaps/${id}/projects`);
  expect(stored.items.find((i) => i.id === itemId)).toMatchObject({ title: 'Alpha', description: 'Theirs', priorityLabel: 'P2' });

  // Reload brings in both changes.
  await page.getByRole('alert').getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(panelOf(page, 'Alpha').getByLabel('Description', { exact: true })).toHaveValue('Theirs');
  await expect(panelOf(page, 'Alpha').getByLabel('Priority label', { exact: true })).toHaveValue('P2');
});

interface Member {
  userId: string;
  name: string;
  email: string;
}
const membersOf = async (call: Awaited<ReturnType<typeof apiAs>>, roadmapId: string) =>
  (await call<{ members: Member[] }>('GET', `/api/roadmaps/${roadmapId}/members`)).members;

test('FR-1.6: an Admin assigns two members and the row lists both names', async ({ page, browser, owner, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const second = await joinByApi(browser, call, id, 'contributor', 'pal');
  const itemId = await seedProject(call, id, 'Build it');
  await page.goto(projectUrl(id, itemId));

  const panel = panelOf(page, 'Build it');
  const group = await openAssignees(panel.getByRole('group', { name: 'Assignees' }));
  await expect(group.getByLabel('Search members', { exact: true })).toBeFocused();
  await expect(group.getByRole('checkbox')).toHaveCount(2);
  // The box ticks once the server has saved it.
  await group.getByLabel(owner.name, { exact: true }).click();
  await expect(group.getByLabel(owner.name, { exact: true })).toBeChecked();
  await group.getByLabel(second.user.name, { exact: true }).click();
  await expect(group.getByLabel(second.user.name, { exact: true })).toBeChecked();
  await expect(projectRow(page, 'Build it')).toContainText(owner.name);
  await expect(projectRow(page, 'Build it')).toContainText(second.user.name);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.reload();
  const again = await openAssignees(panelOf(page, 'Build it').getByRole('group', { name: 'Assignees' }));
  await expect(again.getByLabel(owner.name, { exact: true })).toBeChecked();
  await expect(again.getByLabel(second.user.name, { exact: true })).toBeChecked();

  await again.getByLabel(owner.name, { exact: true }).click();
  await expect(projectRow(page, 'Build it')).not.toContainText(owner.name);
  await expect(projectRow(page, 'Build it')).toContainText(second.user.name);
  await second.context.close();
});

test("FR-1.6: ticking an assignee on a stale list shows the conflict message and never drops someone else's assignment", async ({ page, browser, owner, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const other = await joinByApi(browser, call, id, 'admin', 'carol');
  const itemId = await seedProject(call, id, 'Shared work');
  await page.goto(projectUrl(id, itemId));
  const group = await openAssignees(panelOf(page, 'Shared work').getByRole('group', { name: 'Assignees' }));
  await expect(group.getByRole('checkbox')).toHaveCount(2);

  // A second session assigns Carol; this page has not refetched, so its list still shows nobody assigned.
  const theirs = await apiAs(other.page);
  await theirs('PUT', `/api/roadmaps/${id}/projects/${itemId}/assignees`, { userIds: [(await membersOf(call, id)).find((m) => m.name === other.user.name)!.userId] });
  await expect(group.getByLabel(other.user.name, { exact: true })).not.toBeChecked();

  await group.getByLabel(owner.name, { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Someone else changed this at the same time. Reload and try again.');
  // The list was refetched: Carol is still assigned, and the refused tick did not land.
  await expect(group.getByLabel(other.user.name, { exact: true })).toBeChecked();
  await expect(group.getByLabel(owner.name, { exact: true })).not.toBeChecked();

  // Trying again from the fresh list keeps both.
  await group.getByLabel(owner.name, { exact: true }).click();
  await expect(group.getByLabel(owner.name, { exact: true })).toBeChecked();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  const again = await openAssignees(panelOf(page, 'Shared work').getByRole('group', { name: 'Assignees' }));
  await expect(again.getByLabel(owner.name, { exact: true })).toBeChecked();
  await expect(again.getByLabel(other.user.name, { exact: true })).toBeChecked();
  await other.context.close();
});

test('FR-1.4: an Admin adds a tag, a link and a milestone, saves, and a reload shows them', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Ship it');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Ship it');
  // Each list's add controls are folded behind a button until asked for.
  // Each opens with focus in its first field, so the last one opened, Tags, holds focus.
  for (const name of ['Add a milestone', 'Add a link', 'Add a tag']) await panel.getByRole('button', { name, exact: true }).click();
  await expect(panel.getByLabel('Add a tag', { exact: true })).toBeFocused();

  // The three validation messages.
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.getByText('Enter a tag.', { exact: true })).toBeVisible();
  await panel.getByLabel('Address', { exact: true }).fill('ftp://example.com');
  await panel.getByRole('button', { name: 'Add link', exact: true }).click();
  await expect(panel.getByText('Enter an address that starts with http:// or https://.', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Add milestone', exact: true }).click();
  await expect(panel.getByText('Enter a name and a date.', { exact: true })).toBeVisible();

  await panel.getByLabel('Add a tag', { exact: true }).fill('Urgent');
  await panel.getByLabel('Add a tag', { exact: true }).press('Enter');
  await expect(panel.getByText('Enter a tag.', { exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Remove tag urgent' })).toBeVisible();
  await panel.getByLabel('Add a tag', { exact: true }).fill('later');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await panel.getByRole('button', { name: 'Remove tag later' }).click();
  await expect(panel.getByRole('button', { name: 'Remove tag later' })).toHaveCount(0);

  await panel.getByLabel('Label', { exact: true }).fill('Brief');
  await panel.getByLabel('Address', { exact: true }).fill('https://example.com/brief');
  await panel.getByRole('button', { name: 'Add link', exact: true }).click();
  await expect(panel.getByRole('link', { name: 'Brief' })).toHaveAttribute('href', 'https://example.com/brief');
  await expect(panel.getByText('Enter an address that starts with http:// or https://.', { exact: true })).toHaveCount(0);

  await panel.getByLabel('Name', { exact: true }).fill('Beta');
  await panel.getByLabel('Date', { exact: true }).fill('2027-05-01');
  await panel.getByRole('button', { name: 'Add milestone', exact: true }).click();
  await expect(panel.getByText('Beta')).toBeVisible();

  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Saved.');

  await page.reload();
  const again = panelOf(page, 'Ship it');
  await expect(again.getByRole('button', { name: 'Remove tag urgent' })).toBeVisible();
  await expect(again.getByRole('link', { name: 'Brief' })).toBeVisible();
  await expect(again.getByText('Beta')).toBeVisible();

  // Kept entries keep their ids: removing the link and saving leaves the milestone as it was.
  const before = await call<{ items: { id: string; milestones: { id: string }[] }[] }>('GET', `/api/roadmaps/${id}/projects`);
  const milestoneId = before.items.find((i) => i.id === itemId)!.milestones[0]!.id;
  await again.getByRole('button', { name: 'Remove link Brief' }).click();
  await again.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(again.getByRole('status')).toHaveText('Saved.');
  const after = await call<{ items: { id: string; milestones: { id: string }[]; links: unknown[] }[] }>('GET', `/api/roadmaps/${id}/projects`);
  const stored = after.items.find((i) => i.id === itemId)!;
  expect(stored.links).toEqual([]);
  expect(stored.milestones[0]!.id).toBe(milestoneId);
});

test('FR-1.4: an Admin marks an item blocked by another, and the select does not offer the item itself, its parent or its children', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const parent = await seedProject(call, id, 'Parent item');
  const middle = await seedProject(call, id, 'Middle item', parent);
  await seedProject(call, id, 'Child item', middle);
  const other = await seedProject(call, id, 'Other item');
  await page.goto(projectUrl(id, middle));
  const panel = panelOf(page, 'Middle item');
  await panel.getByRole('button', { name: 'Add an item this is blocked by', exact: true }).click();
  const select = panel.getByLabel('Add an item this is blocked by', { exact: true });

  await expect(select.locator('option')).toHaveCount(2);
  const offered = (await select.locator('option').allInnerTexts()).map((t) => t.trim());
  expect(offered).toContain('Other item');
  for (const left of ['Middle item', 'Parent item', 'Child item']) expect(offered).not.toContain(left);

  await select.selectOption(other);
  // Choosing is not adding: nothing is added until "Add item" is pressed.
  await expect(panel.getByRole('button', { name: 'Remove Other item' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Remove Other item' })).toBeVisible();
  await expect(select.locator('option')).toHaveCount(1);
  await expect(select).toHaveValue('');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Saved.');

  // The other item cannot now be blocked by this one: that would be a cycle.
  await page.goto(projectUrl(id, other));
  await panelOf(page, 'Other item').getByRole('button', { name: 'Add an item this is blocked by', exact: true }).click();
  const otherOptions = panelOf(page, 'Other item').getByLabel('Add an item this is blocked by', { exact: true }).locator('option');
  await expect(otherOptions.first()).toBeAttached();
  expect((await otherOptions.allInnerTexts()).map((t) => t.trim())).not.toContain('Middle item');

  await page.goto(projectUrl(id, middle));
  await expect(panelOf(page, 'Middle item').getByRole('button', { name: 'Remove Other item' })).toBeVisible();
  await panelOf(page, 'Middle item').getByRole('button', { name: 'Remove Other item' }).click();
  await panelOf(page, 'Middle item').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panelOf(page, 'Middle item').getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(panelOf(page, 'Middle item').getByRole('button', { name: /^Remove / })).toHaveCount(0);
});

test('an item that starts before its blocker ends shows "Starts before {blocker} ends."', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const blocker = await seedProject(call, id, 'Foundations');
  const item = await seedProject(call, id, 'Walls');
  await call('PATCH', `/api/roadmaps/${id}/projects/${blocker}`, { version: 1, startDate: '2027-01-01', endDate: '2027-06-01' });
  await call('PATCH', `/api/roadmaps/${id}/projects/${item}`, { version: 1, startDate: '2027-05-01', endDate: '2027-07-01', blockedBy: [blocker] });
  await page.goto(projectUrl(id, item));
  await expect(panelOf(page, 'Walls').getByText('Starts before Foundations ends.', { exact: true })).toBeVisible();
  await expect(projectRow(page, 'Walls').getByRole('img', { name: 'Has warnings' })).toBeVisible();
});

test('a Contributor sees assignees and the priority label read-only', async ({ browser, call, roadmap }) => {
  const id = roadmap.id;
  const guest = await joinByApi(browser, call, id, 'contributor', 'helper3');
  const mine = await seedProject(call, id, 'Mine');
  const helper = (await membersOf(call, id)).find((m) => m.email === guest.user.email)!;
  await call('PUT', `/api/roadmaps/${id}/projects/${mine}/assignees`, { userIds: [helper.userId] });
  await call('PUT', `/api/roadmaps/${id}/projects/${mine}/priority-label`, { label: 'P2' });

  const p = guest.page;
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(projectUrl(id, mine));
  const panel = panelOf(p, 'Mine');
  // Assigned, so the text fields are editable; assignees and the label still are not.
  await expect(panel.getByLabel('Title', { exact: true })).toBeEditable();
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await expect(panel.getByRole('group', { name: 'Assignees' })).toContainText(helper.name);
  await expect(panel.getByLabel('Priority label', { exact: true })).toBeDisabled();
  await expect(panel.getByLabel('Priority label', { exact: true })).toHaveValue('P2');
  await expectNoA11yViolations(p);
  await guest.context.close();
});

test('with unsaved text in the panel, changing assignees and the priority label keeps the text, and Save succeeds and everything persists', async ({ page, owner, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  await panel.getByLabel('Title', { exact: true }).fill('Alpha, renamed');

  await (await openAssignees(panel.getByRole('group', { name: 'Assignees' }))).getByLabel(owner.name, { exact: true }).click();
  await expect(projectRow(page, 'Alpha')).toContainText(owner.name);
  await panel.getByLabel('Priority label', { exact: true }).selectOption('P3');
  await expect(projectRow(page, 'Alpha')).toContainText('1 · P3');
  await expect(panel.getByLabel('Title', { exact: true })).toHaveValue('Alpha, renamed');
  await expect(page.getByRole('alert')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panelOf(page, 'Alpha, renamed').getByRole('status')).toHaveText('Saved.');
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.reload();
  const again = panelOf(page, 'Alpha, renamed');
  await expect(again.getByRole('group', { name: 'Assignees' })).toContainText(owner.name);
  await expect(again.getByLabel('Priority label', { exact: true })).toHaveValue('P3');
});

test('tags, links, milestones and blocked by count as unsaved edits and are asked about before leaving', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  await panel.getByRole('button', { name: 'Add a tag', exact: true }).click();
  await panel.getByLabel('Add a tag', { exact: true }).fill('x');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Discard your unsaved changes to Alpha?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await panel.getByRole('button', { name: 'Remove tag x' }).click();
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(`/r/${id}/projects`);
});

test('FR-1.4: arrow keys on the "blocked by" select add nothing; "Add item" adds the choice and keeps focus on the select', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Target item');
  await seedProject(call, id, 'First choice');
  await seedProject(call, id, 'Second choice');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Target item');
  await panel.getByRole('button', { name: 'Add an item this is blocked by', exact: true }).click();
  const select = panel.getByLabel('Add an item this is blocked by', { exact: true });
  const add = panel.getByRole('button', { name: 'Add item', exact: true });

  // With nothing chosen, the button explains instead of adding.
  await add.click();
  await expect(panel.getByText('Choose an item.', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Remove / })).toHaveCount(0);

  await select.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('button', { name: /^Remove / })).toHaveCount(0);

  await select.selectOption({ label: 'Second choice' });
  await expect(panel.getByRole('button', { name: /^Remove / })).toHaveCount(0);
  await add.click();
  await expect(panel.getByRole('button', { name: 'Remove Second choice' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Remove / })).toHaveCount(1);
  await expect(panel.getByText('Choose an item.', { exact: true })).toHaveCount(0);
  await expect(select).toHaveValue('');
  await expect(select).toBeFocused();
});

test('the "blocked by" choices are indented by level with non-breaking spaces, which a select keeps', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const top = await seedProject(call, id, 'Top item');
  const mid = await seedProject(call, id, 'Mid item', top);
  await seedProject(call, id, 'Deep item', mid);
  const lone = await seedProject(call, id, 'Lone item');
  await page.goto(projectUrl(id, lone));
  await panelOf(page, 'Lone item').getByRole('button', { name: 'Add an item this is blocked by', exact: true }).click();
  const options = panelOf(page, 'Lone item').getByLabel('Add an item this is blocked by', { exact: true }).locator('option');
  await expect(options).toHaveCount(4);
  // The raw text, not trimmed: two non-breaking spaces a level.
  expect(await options.allTextContents()).toEqual(['Choose an item', 'Top item', '\u00a0\u00a0Mid item', '\u00a0\u00a0\u00a0\u00a0Deep item']);
});

test('removing a tag keeps focus in the tag list: the next remove button, else the previous, else the add field; a full list hands focus to its last tag', async ({ page, call, roadmap }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = roadmap.id;
  const itemId = await seedProject(call, id, 'Alpha');
  await page.goto(projectUrl(id, itemId));
  const panel = panelOf(page, 'Alpha');
  await panel.getByRole('button', { name: 'Add a tag', exact: true }).click();
  const tag = panel.getByLabel('Add a tag', { exact: true });
  for (const t of ['a', 'b', 'c']) {
    await tag.fill(t);
    await tag.press('Enter');
  }
  await panel.getByRole('button', { name: 'Remove tag b' }).click();
  await expect(panel.getByRole('button', { name: 'Remove tag c' })).toBeFocused();
  await panel.getByRole('button', { name: 'Remove tag c' }).click();
  await expect(panel.getByRole('button', { name: 'Remove tag a' })).toBeFocused();
  await panel.getByRole('button', { name: 'Remove tag a' }).click();
  await expect(tag).toBeFocused();

  // At ten tags the field goes away; focus must not fall to the page.
  for (let n = 1; n <= 10; n++) {
    await tag.fill(`t${n}`);
    await tag.press('Enter');
  }
  await expect(tag).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Remove tag t10' })).toBeFocused();
});
