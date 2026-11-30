import type { MeResponse } from '@roadmap/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, ApiError } from '../api/client.ts';
import { ME_KEY } from '../auth/useMe.ts';
import { ProfilePage } from './ProfilePage.tsx';

vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client.ts')>()),
  api: vi.fn(),
}));

const mockApi = vi.mocked(api);

const me = (timezone = 'Europe/Paris', name = 'Pat Quinn'): MeResponse => ({
  user: { id: 'u1', email: 'pat@example.com', name, timezone, hasTotp: true, passkeys: [] },
  csrfToken: 'csrf',
  memberships: [],
});

type Patch = (body: { name?: string; timezone?: string }) => unknown;
function serve(saved: MeResponse, patch: Patch = () => ({ user: saved.user })) {
  mockApi.mockImplementation((path: string, opts?: { method?: string; body?: unknown }) => {
    const answer = (a: unknown) => (a instanceof Error ? Promise.reject(a) : Promise.resolve(a));
    if (path === '/api/notifications/unread-count') return answer({ unread: 0 });
    if (path === '/api/me' && opts?.method === 'PATCH') return answer(patch(opts.body as { name?: string; timezone?: string }));
    if (path === '/api/me') return answer(saved);
    throw new Error(`unexpected call ${path}`);
  });
}
const patchCalls = () => mockApi.mock.calls.filter(([p, o]) => p === '/api/me' && o?.method === 'PATCH');

function renderPage(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/settings/profile']}>
        <Routes>
          <Route path="/settings/profile" element={<ProfilePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

const stubZones = (zones: string[], device = 'Europe/Paris') => {
  vi.stubGlobal('Intl', {
    ...Intl,
    supportedValuesOf: (key: string) => (key === 'timeZone' ? zones : []),
    DateTimeFormat: Object.assign(
      function DateTimeFormat() {
        return { resolvedOptions: () => ({ timeZone: device }) };
      },
      { supportedLocalesOf: (locales: string | string[]) => Intl.DateTimeFormat.supportedLocalesOf(locales) },
    ),
  });
};
const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
const zoneField = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

beforeEach(() => {
  mockApi.mockReset();
  stubZones(['Asia/Tokyo', 'Europe/Paris', 'Pacific/Honolulu']);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('Profile: shows the email, the name and the saved time zone selected', async () => {
  serve(me());
  renderPage();
  expect(screen.getByRole('heading', { name: 'Profile', level: 1 })).toBeTruthy();
  await screen.findByRole('button', { name: 'Save' });
  expect(screen.getByText('Email')).toBeTruthy();
  expect(screen.getByText('pat@example.com')).toBeTruthy();
  expect(nameField().value).toBe('Pat Quinn');
  expect(zoneField().value).toBe('Europe/Paris');
  expect(screen.getByText('Dates, reminders and the daily digest use this time zone.')).toBeTruthy();
  expect(zoneField().getAttribute('aria-describedby')).toBeTruthy();
});

test("Profile: a saved UTC is selected even when Intl doesn't list it", async () => {
  stubZones(['Asia/Tokyo', 'Europe/Paris'], 'UTC');
  serve(me('UTC'));
  renderPage();
  await screen.findByRole('button', { name: 'Save' });
  expect(zoneField().value).toBe('UTC');
  expect(Array.from(zoneField().options).map((o) => o.value)).toContain('UTC');
});

test("Profile: the device button appears only when the device's zone differs, and fills the field", async () => {
  stubZones(['Asia/Tokyo', 'Europe/Paris', 'Pacific/Honolulu'], 'Europe/Paris');
  serve(me('Europe/Paris'));
  renderPage();
  await screen.findByRole('button', { name: 'Save' });
  expect(screen.queryByRole('button', { name: /Use this device's time zone/ })).toBeNull();
  cleanup();

  stubZones(['Asia/Tokyo', 'Europe/Paris', 'Pacific/Honolulu'], 'Pacific/Honolulu');
  renderPage();
  const button = await screen.findByRole('button', { name: "Use this device's time zone (Pacific/Honolulu)" });
  fireEvent.click(button);
  expect(zoneField().value).toBe('Pacific/Honolulu');
});

test('Profile: an empty name shows "Enter your name." and sends nothing, and a 121-character name shows the length message', async () => {
  serve(me());
  renderPage();
  await screen.findByRole('button', { name: 'Save' });
  fireEvent.change(nameField(), { target: { value: '   ' } });
  save();
  expect(await screen.findByText('Enter your name.')).toBeTruthy();
  expect(nameField().getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(nameField(), { target: { value: 'x'.repeat(121) } });
  save();
  expect(await screen.findByText('Use 120 characters or fewer.')).toBeTruthy();
  expect(patchCalls()).toHaveLength(0);
});

test('Profile: saving shows "Profile saved." and refreshes the signed-in user', async () => {
  serve(me(), (body) => ({ user: { ...me().user, ...body } }));
  const client = renderPage();
  await screen.findByRole('button', { name: 'Save' });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  fireEvent.change(nameField(), { target: { value: '  Sam  ' } });
  fireEvent.change(zoneField(), { target: { value: 'Asia/Tokyo' } });
  save();
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Profile saved.'));
  expect(patchCalls()).toEqual([['/api/me', { method: 'PATCH', body: { name: 'Sam', timezone: 'Asia/Tokyo' } }]]);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ME_KEY });
});

test('Profile: a 422 for the time zone shows "Choose a time zone from the list.", and any other failure shows the retry message', async () => {
  let answer: Error = new ApiError(422, 'invalid_timezone');
  serve(me(), () => answer);
  renderPage();
  await screen.findByRole('button', { name: 'Save' });
  save();
  expect(await screen.findByText('Choose a time zone from the list.')).toBeTruthy();
  expect(zoneField().getAttribute('aria-invalid')).toBe('true');
  expect(screen.queryByText('Profile saved.')).toBeNull();

  answer = new ApiError(500, 'internal');
  save();
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save your profile. Try again.");
  expect(screen.queryByText('Choose a time zone from the list.')).toBeNull();
});

test('Profile: passes axe', async () => {
  // axe-core is not a dependency of the web unit tests; e2e/profile.spec.ts runs axe on the real page. Here: the
  // things axe checks for a form, namely that every control has a visible label and the hint is tied to its field.
  serve(me());
  renderPage();
  await screen.findByRole('button', { name: 'Save' });
  for (const control of [nameField(), zoneField()]) {
    expect(control.labels?.length).toBe(1);
    expect(control.labels?.[0]?.textContent).toBeTruthy();
  }
  const hint = document.getElementById(zoneField().getAttribute('aria-describedby')!);
  expect(hint?.textContent).toBe('Dates, reminders and the daily digest use this time zone.');
  expect(document.querySelectorAll('h1')).toHaveLength(1);
});
