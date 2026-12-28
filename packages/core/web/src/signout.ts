// Signing this browser out, for the phone Menu and the Settings index.
import { useState } from 'preact/hooks';
import { api } from './api.ts';
import { forgetBoot } from './net.ts';

export function useSignOut() {
  const [leaving, setLeaving] = useState(false);
  const signOut = async () => {
    setLeaving(true);
    try {
      await api.post('/api/auth/signout');
    } finally {
      forgetBoot();
      location.href = '/signin';
    }
  };
  return { leaving, signOut };
}
