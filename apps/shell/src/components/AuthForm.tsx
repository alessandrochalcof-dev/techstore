import { Button, Card, Input } from '@techstore/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { Credentials } from '../api/client';

interface Props {
  title: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  notice?: string | null;
  footer: ReactNode;
  onSubmit: (c: Credentials) => void;
}

export function AuthForm({ title, submitLabel, pending, error, notice, footer, onSubmit }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ email, password });
  };

  return (
    <Card title={title} footer={footer} className="mx-auto max-w-md">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {notice && (
          <p className="rounded-md bg-green-50 p-3 text-sm text-green-800" role="status">
            {notice}
          </p>
        )}
        <Input
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          label="Contraseña"
          type="password"
          autoComplete={submitLabel === 'Crear cuenta' ? 'new-password' : 'current-password'}
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" loading={pending} className="w-full">
          {submitLabel}
        </Button>
      </form>
    </Card>
  );
}
