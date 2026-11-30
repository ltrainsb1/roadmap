import type { MeResponse, UpdateProfileRequest } from '@roadmap/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client.ts';
import { SETTINGS_LOAD_FAILED } from '../api/errors.ts';
import { ME_KEY, useMe } from '../auth/useMe.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Layout } from '../ui/Layout.tsx';
import { SelectField } from '../ui/SelectField.tsx';
import { useFocusFirstError } from '../ui/useFocusFirstError.ts';
import { SettingsTabs } from './SettingsTabs.tsx';

const NAME_MAX = 120;
const NAME_EMPTY = 'Enter your name.';
const NAME_LONG = 'Use 120 characters or fewer.';
const ZONE_UNKNOWN = 'Choose a time zone from the list.';
const SAVE_FAILED = "Couldn't save your profile. Try again.";

/** The zones the browser knows, with `extra` ones added when it leaves them out (some browsers omit UTC). */
function zoneList(extra: readonly string[]): string[] {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([...known, ...extra])].sort();
}

const deviceZone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

function useSaveProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateProfileRequest) => api<{ user: MeResponse['user'] }>('/api/me', { method: 'PATCH', body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ME_KEY }),
  });
}

interface Errors {
  name?: string;
  timezone?: string;
  form?: string;
}

function ProfileForm({ user }: { user: MeResponse['user'] }) {
  const save = useSaveProfile();
  const form = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(user.name);
  const [timezone, setTimezone] = useState(user.timezone);
  const [errors, setErrors] = useState<Errors>({});
  const [saved, setSaved] = useState(false);
  const [submits, setSubmits] = useState(0);
  const sending = useRef(false);
  const device = deviceZone();
  const zones = useMemo(() => zoneList([user.timezone, ...(device ? [device] : [])]), [user.timezone, device]);
  useFocusFirstError(form, submits > 0 && (errors.name || errors.timezone || errors.form) ? submits : 0);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sending.current) return;
    const trimmed = name.trim();
    setSaved(false);
    setSubmits((n) => n + 1);
    if (trimmed === '' || trimmed.length > NAME_MAX) {
      setErrors({ name: trimmed === '' ? NAME_EMPTY : NAME_LONG });
      return;
    }
    setErrors({});
    sending.current = true;
    save.mutate(
      { name: trimmed, timezone },
      {
        onSuccess: () => {
          setName(trimmed);
          setSaved(true);
        },
        onError: (err) =>
          setErrors(err instanceof ApiError && err.status === 422 && err.code === 'invalid_timezone' ? { timezone: ZONE_UNKNOWN } : { form: SAVE_FAILED }),
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  return (
    <form ref={form} onSubmit={onSubmit} noValidate className="prefs-form">
      <div className="field">
        <span className="label">Email</span>
        <p>{user.email}</p>
      </div>
      <Field
        id="profile-name"
        name="name"
        label="Name"
        autoComplete="name"
        value={name}
        error={errors.name}
        onChange={(e) => {
          setName(e.target.value);
          setSaved(false);
        }}
      />
      <SelectField
        id="profile-timezone"
        name="timezone"
        label="Time zone"
        hint="Dates, reminders and the daily digest use this time zone."
        value={timezone}
        error={errors.timezone}
        onChange={(e) => {
          setTimezone(e.target.value);
          setSaved(false);
        }}
      >
        {zones.map((z) => (
          <option key={z} value={z}>
            {z}
          </option>
        ))}
      </SelectField>
      {device && device !== user.timezone && (
        <p>
          <Button
            onClick={() => {
              setTimezone(device);
              setSaved(false);
            }}
          >
            {`Use this device's time zone (${device})`}
          </Button>
        </p>
      )}
      {errors.form && <Alert>{errors.form}</Alert>}
      <Button type="submit" variant="primary">
        Save
      </Button>
      <div role="status" className="saved">
        {saved ? 'Profile saved.' : ''}
      </div>
    </form>
  );
}

export function ProfilePage() {
  const me = useMe();
  return (
    <Layout width="wide" signedIn>
      <SettingsTabs current="profile" />
      <h1>Profile</h1>
      {me.isPending && <p role="status">Loading</p>}
      {me.data && <ProfileForm key={me.data.user.id} user={me.data.user} />}
      {me.isError && (
        <>
          <Alert>{SETTINGS_LOAD_FAILED}</Alert>
          <Button onClick={() => void me.refetch()}>Try again</Button>
        </>
      )}
    </Layout>
  );
}
