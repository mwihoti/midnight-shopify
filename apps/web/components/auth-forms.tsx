'use client';

import { Alert, AlertDescription, AlertTitle, Button, FormField, Input } from '@veilcommerce/ui';
import { useActionState } from 'react';

import { loginAction } from '@/app/login/actions';
import { registerAction } from '@/app/register/actions';
import { INITIAL_FORM_STATE, type FormState } from '@/lib/forms';

/**
 * Register / login forms (M1 design §5.2). Client components only so `useActionState` can show
 * field errors and the pending state; validation and the API call happen in the server actions
 * (`app/register/actions.ts`, `app/login/actions.ts`). Plain `<form action>` posts work without
 * JavaScript too. No inline scripts (CSP), no client-side API calls.
 */

function FormAlert({ state }: { state: FormState }) {
  if (state.status !== 'error' || !state.message) return null;
  return (
    <Alert variant="destructive" data-testid="form-error">
      <AlertTitle>Could not continue</AlertTitle>
      <AlertDescription>{state.message}</AlertDescription>
    </Alert>
  );
}

export function RegisterForm() {
  const [state, action, pending] = useActionState(registerAction, INITIAL_FORM_STATE);
  return (
    <form action={action} className="grid gap-5" data-slot="register-form">
      <FormAlert state={state} />
      <FormField label="Email" htmlFor="register-email" error={state.fieldErrors['email']}>
        <Input
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.values['email'] ?? ''}
        />
      </FormField>
      <FormField
        label="Password"
        htmlFor="register-password"
        description="At least 10 characters. Stored as a scrypt hash; no password reset exists yet (arrives in M4)."
        error={state.fieldErrors['password']}
      >
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
        />
      </FormField>
      <FormField
        label="Organisation name"
        htmlFor="register-orgName"
        description="The tenant that owns your stores. Leave empty to use the part of your email before the @."
        error={state.fieldErrors['orgName']}
      >
        <Input
          name="orgName"
          type="text"
          autoComplete="organization"
          maxLength={120}
          defaultValue={state.values['orgName'] ?? ''}
        />
      </FormField>
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? 'Creating account…' : 'Create account'}
      </Button>
    </form>
  );
}

export interface LoginFormProps {
  /** Already validated with `safeNextPath`; forwarded as a hidden field and re-validated server-side. */
  next?: string | undefined;
}

export function LoginForm({ next }: LoginFormProps) {
  const [state, action, pending] = useActionState(loginAction, INITIAL_FORM_STATE);
  return (
    <form action={action} className="grid gap-5" data-slot="login-form">
      <FormAlert state={state} />
      {next !== undefined ? <input type="hidden" name="next" value={next} /> : null}
      <FormField label="Email" htmlFor="login-email" error={state.fieldErrors['email']}>
        <Input
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.values['email'] ?? ''}
        />
      </FormField>
      <FormField label="Password" htmlFor="login-password" error={state.fieldErrors['password']}>
        <Input name="password" type="password" autoComplete="current-password" required />
      </FormField>
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}
