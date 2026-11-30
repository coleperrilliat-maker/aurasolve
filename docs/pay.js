import {readSession,post,signOut} from './session.js';
const error = document.getElementById("pay-error");
let confirming=false;
function showError(message) {
  error.hidden = !message;
  error.textContent = message || "";
}

async function loadStripe(key) {
  if (!window.Stripe) await new Promise((resolve,reject) => {
    const script=document.createElement('script');
    const timer=setTimeout(()=>{script.remove();reject(new Error('Secure checkout could not load. Please try again.'));},12000);
    script.src='https://js.stripe.com/endive/stripe.js';script.async=true;
    script.onload=()=>{clearTimeout(timer);resolve();};
    script.onerror=()=>{clearTimeout(timer);script.remove();reject(new Error('Secure checkout could not load. Please try again.'));};
    document.head.append(script);
  });
  return window.Stripe(key);
}

function showTotal(session) {
  const amount = session?.total?.total?.amount;
  if (amount) {
    document.getElementById("due").textContent = amount;
    document.getElementById("line-price").textContent = amount;
  }
  if (session && Object.prototype.hasOwnProperty.call(session, "canConfirm")) {
    document.getElementById("pay").disabled = confirming || !session.canConfirm;
  }
}

document.getElementById('pay-retry').onclick=()=>location.reload();
document.getElementById("pay-logout").onclick = async event => {
  event.currentTarget.disabled=true;
  try { await signOut(); location.assign('/login?next=/pay'); }
  catch(err){showError(err.message);document.getElementById('pay-logout').disabled=false;}
};

try {
  const session = await readSession();
  if (!session.signedIn) location.replace('/login?next=/pay');
  else if (!session.paywall || session.paid) location.replace('/account');
  else {
  document.getElementById('pay-account').textContent=`Signed in as ${session.email}`;
  if(session.introEligible===false) {
    document.getElementById('pay-title').textContent='Unlimited solves';
    document.getElementById('pay-description').textContent='$8.99 a week. Cancel anytime.';
    document.getElementById('line-label').textContent='Weekly plan';
    document.getElementById('pay').textContent='Start my weekly plan';
  }
  document.getElementById('pay-status').textContent='Loading secure checkout…';
  try {
    const checkoutSession = await post("/api/v1/auth/web/checkout", {plan: "weekly", embedded: true});
    if (checkoutSession.url) {
      location.assign(checkoutSession.url);
    } else if (!checkoutSession.clientSecret || !checkoutSession.publishableKey) {
      throw new Error("Secure checkout is temporarily unavailable. Please try again.");
    } else {
      const stripe = await loadStripe(checkoutSession.publishableKey);
      const init = stripe.initCheckoutElementsSdk?.bind(stripe) || stripe.initCheckout?.bind(stripe);
      if (!init) throw new Error("Stripe checkout isn't available in this browser. Refresh and try again.");
      let checkout = init({
        clientSecret: checkoutSession.clientSecret,
        elementsOptions: {
          appearance: {
            theme: "stripe",
            variables: {
              colorPrimary: "#3b6cff",
              borderRadius: "12px",
              fontFamily: "Inter, system-ui, sans-serif",
            },
          },
        },
      });
      if (checkout?.then) checkout = await checkout;
      document.getElementById('pay-status').hidden=true;
      document.getElementById('pay-content').hidden=false;
      checkout.on("change", showTotal);
      if (typeof checkout.createExpressCheckoutElement === "function") {
        const express = checkout.createExpressCheckoutElement({buttonHeight: 48, layout: {maxColumns: 1, maxRows: 1}});
        express.on("ready", ({availablePaymentMethods}) => {
          const available = availablePaymentMethods && Object.values(availablePaymentMethods).some(Boolean);
          document.getElementById("express-checkout").hidden = !available;
          document.getElementById("pay-or").hidden = !available;
        });
        express.on('confirm', event=>confirmPayment(event));
        express.mount("#express-checkout");
      }
      checkout.createPaymentElement({
        layout: {type: "tabs"},
        wallets: {link: "never"},
        walletOptions: {emailRequired: false, phoneNumberRequired: false},
        // Stripe collects any required name, email or phone itself. Hiding a
        // field with "never" requires us to supply it during confirmation.
        fields: {billingDetails: {address: "if_required"}},
      }).mount("#payment-element");
      async function confirmPayment(expressEvent) {
        if(confirming)return;
        confirming=true;
        const button = document.getElementById("pay");
        const label = button.textContent;
        button.disabled = true;
        button.textContent = "Starting your plan…";
        showError("");
        try {
          const ready = await checkout.loadActions();
          if (ready?.type === "error") throw new Error(ready.error?.message || "Payment couldn't start.");
          const actions = ready?.actions || ready;
          const session = actions.getSession?.();
          const total = session?.total?.total;
          if (total) {
            void total.amount;
            void total.minorUnitsAmount;
            void total.currency;
            void total.minorUnitsAmountDivisor;
            showTotal(session);
          }
          const confirm = actions.confirm?.bind(actions) || checkout.confirm?.bind(checkout);
          if (!confirm) throw new Error("Payment couldn't start. Refresh the page and try again.");
          const result = await confirm(expressEvent?{expressCheckoutConfirmEvent:expressEvent}:{});
          if (result?.type === "error") throw new Error(result.error?.message || "Payment didn't go through.");
          if (result?.error?.message) throw new Error(result.error.message);
        } catch (err) {
          showError(err.message || "Payment didn't go through. Check the card and try again.");
          confirming=false;
          button.disabled = false;
          button.textContent = label;
        }
      }
      document.getElementById('pay').onclick=()=>confirmPayment();
      const ready=await checkout.loadActions();
      if(ready?.type==='error')throw new Error(ready.error?.message || 'Secure checkout could not load. Please try again.');
      showTotal((ready.actions || ready).getSession?.());
    }
  } catch (err) {
    if(err.status===409){location.replace('/account');}
    else throw err;
  }
  }
} catch(err) {
  document.getElementById('pay-status').hidden=true;
  document.getElementById('pay-content').hidden=true;
  document.getElementById('pay-retry').hidden=false;
  showError(err.message || 'Unable to check your account. Please try again.');
}
