export function isNavigationAbort(error) {
  return error?.code === 'ERR_ABORTED' || error?.errno === -3 ||
    /ERR_ABORTED/.test(error?.message || '');
}

export function createPreviewNavigation(contents) {
  let latest = null;

  function navigate(url, { force = false } = {}) {
    if (!force && latest?.url === url && latest.loading) return latest.promise;
    if (!force && contents.getURL() === url && !contents.isLoading()) return Promise.resolve(url);
    const request = { url, loading: true };
    latest = request;
    request.promise = new Promise((resolve, reject) => {
      let finished = false;
      const finish = (value, error) => {
        if (finished) return;
        finished = true;
        request.loading = false;
        contents.removeListener('dom-ready', onReady);
        if (error) reject(error);
        else resolve(value);
      };
      const onReady = () => {
        if (latest === request && contents.getURL() === url) finish(url);
      };
      contents.on('dom-ready', onReady);
      const aborted = () => {
        if (latest !== request) {
          latest.promise.then((value) => finish(value), (error) => finish(null, error));
        } else {
          const current = contents.getURL();
          finish(current && current !== 'about:blank' ? current : url);
        }
      };
      contents.loadURL(url).then(() => {
        if (latest === request) finish(contents.getURL() || url);
      }, (error) => {
        if (isNavigationAbort(error)) aborted();
        else if (latest === request) finish(null, error);
        else latest.promise.then((value) => finish(value), (nextError) => finish(null, nextError));
      });
    });
    return request.promise;
  }

  return navigate;
}
