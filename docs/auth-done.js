if (new URLSearchParams(location.search).has('error')) {
  document.querySelector('h1').textContent = 'Connection interrupted';
  document.querySelector('.lead').textContent = 'Your website account is still signed in. Reopen AuraSolve and choose Sign in to reconnect the extension.';
}
