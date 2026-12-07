(() => {
  const status = document.createElement('span');
  status.id = 'offlineStatus';
  status.className = 'offline-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const version = document.querySelector('.version-chip');
  if (version?.parentNode) version.insertAdjacentElement('afterend', status);

  let offlineReady = false;
  function refreshStatus() {
    const online = navigator.onLine;
    status.textContent = online
      ? (offlineReady ? 'ONLINE · OFFLINE READY' : 'ONLINE · OFFLINE SETUP')
      : 'OFFLINE · LOCAL MODE';
    status.dataset.state = online ? 'online' : 'offline';
    status.title = online
      ? (offlineReady
        ? 'The app shell is cached. Locally saved custom blocks and textures can be used without internet.'
        : 'The app is preparing its offline cache. Keep this page open while connected, then reload once.')
      : 'No internet connection. The app uses cached files and locally saved custom blocks.';
  }

  refreshStatus();
  window.addEventListener('online', refreshStatus);
  window.addEventListener('offline', refreshStatus);

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      offlineReady = true;
      refreshStatus();
    });
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        offlineReady = true;
        refreshStatus();
      })
      .catch((error) => console.warn('[BVB offline] Service worker registration failed:', error));
  } else {
    status.textContent = navigator.onLine ? 'ONLINE · OFFLINE UNSUPPORTED' : 'OFFLINE · LIMITED';
    status.title = 'Offline app caching requires a secure browser origin with service worker support.';
  }
})();