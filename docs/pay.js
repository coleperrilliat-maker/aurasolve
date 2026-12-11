import {readSession, post, signOut} from './session.js';

const $ = id => document.getElementById(id);
const error = $('pay-error');
let starting = false;

function showError(message) {
  error.hidden = !message;
  error.textContent = message || '';
}

$('pay-retry').onclick = () => location.reload();
$('pay-logout').onclick = async event => {
  event.currentTarget.disabled = true;
  try {
    await signOut();
    location.assign('/login?next=/pay');
  } catch (err) {
    showError(err.message);
    event.currentTarget.disabled = false;
  }
};

async function startCheckout() {
  if (starting) return;
  starting = true;
  const button = $('pay');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Opening Stripe checkout…';
  showError('');
  try {
    const res = await post('/api/v1/auth/web/checkout', {plan: 'weekly'});
    if (!res?.url) throw new Error('Secure checkout is temporarily unavailable. Please try again.');
    location.assign(res.url);
  } catch (err) {
    if (err.status === 409) {
      location.replace('/account');
      return;
    }
    showError(err.message || 'Checkout is unavailable right now. Please try again.');
    starting = false;
    button.disabled = false;
    button.textContent = label;
  }
}

try {
  const session = await readSession({fresh: true});
  if (!session.signedIn) {
    location.replace('/login?next=/pay');
  } else if (!session.paywall || session.paid) {
    location.replace('/account');
  } else {
    $('pay-account').textContent = `Signed in as ${session.email}`;
    if (session.introEligible === false) {
      $('pay-title').textContent = 'AuraSolve Pro · $8.99/week';
      $('pay-description').textContent = 'Unlimited solves every week. $8.99 every week. Cancel anytime.';
      $('line-price').textContent = '$8.99';
      $('due').textContent = '$8.99';
      $('line-renew').textContent = 'Every week';
      $('pay').textContent = 'Upgrade to Pro · $8.99/week';
    }
    if (new URLSearchParams(location.search || '').get('canceled') === '1') {
      showError('Checkout was canceled. You can continue anytime below.');
    }
    $('pay-status').hidden = true;
    $('pay-content').hidden = false;
    $('pay').disabled = false;
    $('pay').onclick = startCheckout;
  }
} catch (err) {
  $('pay-status').hidden = true;
  $('pay-content').hidden = true;
  $('pay-retry').hidden = false;
  showError(err.message || 'Unable to check your account. Please try again.');
}
