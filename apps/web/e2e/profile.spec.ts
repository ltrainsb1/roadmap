import { expectNoA11yViolations, useCspGuard } from './helpers.ts';
import { expect, test } from './fixtures.ts';

useCspGuard();

test('Profile: a person changes their name and time zone, and both persist after a reload and show on the members page', async ({ page, roadmap }) => {
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Time zone')).toHaveValue('UTC');

  await page.getByLabel('Name').fill('  Renamed Owner  ');
  await page.getByLabel('Time zone').selectOption('Pacific/Honolulu');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Profile saved.' })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Name')).toHaveValue('Renamed Owner');
  await expect(page.getByLabel('Time zone')).toHaveValue('Pacific/Honolulu');

  // The header shows no name, so the members page is where it appears.
  await page.goto(`/r/${roadmap.id}/members`);
  await expect(page.getByTestId('member-row').filter({ hasText: 'Renamed Owner' })).toBeVisible();
});

test('Profile: an empty name is refused with a message, and the page passes axe with no sideways scroll', async ({ page, owner }) => {
  void owner;
  await page.goto('/settings/profile');
  await expect(page.getByLabel('Name')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByLabel('Name').fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await expect(page.getByLabel('Name')).toBeFocused();
  await expectNoA11yViolations(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
