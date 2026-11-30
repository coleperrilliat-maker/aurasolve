import {readSession} from './session.js';
try {
  const session = await readSession();
  if (session.signedIn) document.getElementById('lead').textContent = `Signed in as ${session.email}. Add AuraSolve to Chrome, then click Sign in in the extension to connect this account automatically.`;
} catch { /* Installation remains available while account lookup is offline. */ }
