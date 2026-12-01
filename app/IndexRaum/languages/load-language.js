(() => {
  const scriptUrl = document.currentScript.src;
  const languageUrl = new URL('default.js', scriptUrl);
  const appUrl = new URL('../app.js', scriptUrl);

  function showLoadError(message, error) {
    console.error(message, error);
    const status = document.querySelector('#storageStatus');
    status.textContent = `${message} ${error.message}`;
    status.closest('.storage-note').classList.add('error');
  }

  function loadApplication() {
    const appScript = document.createElement('script');
    appScript.src = appUrl.href;
    appScript.onerror = () => showLoadError('Could not load app.js:', new Error('The application script could not be loaded.'));
    document.body.append(appScript);
  }

  const languageScript = document.createElement('script');
  languageScript.src = languageUrl.href;
  languageScript.onload = loadApplication;
  languageScript.onerror = () => showLoadError('Could not load languages/default.js:', new Error('The language script could not be loaded.'));
  document.head.append(languageScript);
})();
