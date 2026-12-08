export function accessState(account) {
  if(!account)return 'checking';
  if(!account.signedIn)return 'signin';
  return account.paywall && !account.paid && !(account.freeLeft>0)?'plan':'ready';
}
export function upgradeMessage(account) {
  const total = account?.freeTotal || 10;
  return `You've used your ${total} free questions for today. Upgrade to Pro for $8.99/week for unlimited questions, or come back tomorrow.`;
}
export function accessError(account) {
  const state=accessState(account);
  if(state==='ready')return null;
  return Object.assign(new Error(state==='plan'?upgradeMessage(account):'Sign in to use AuraSolve. Open the extension and choose Sign in.'),{code:state==='plan'?'paywall':'signin'});
}
export const PROTECTED_ACTIONS=new Set(['writeEditor','trustedDrag','captureScreen','quizPrefetch','formsSolveAll','formSolve','shotSolve','quickSolve','pressPoint','regionSolve','regionPicked','pilotStart','pilotOpen','pilotAction','ask','prepareField','solve','apply','submitField','advanceQuestion','similarQuestion','nextProblem','acknowledge','continuation','similar','next']);
