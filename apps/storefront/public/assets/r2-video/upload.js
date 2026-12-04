const MiB = 1024 * 1024;
const maxSourceBytes = 50 * MiB;
const reviewLimit = 10 * MiB;

function isMp4OrMov(file) {
  return /\.(mp4|m4v|mov)$/i.test(file.name) || /^video\/(mp4|quicktime|x-m4v)$/i.test(file.type);
}

async function jsonResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'Media upload failed. Please try again.');
  return data;
}

function putVideo(file, url, signal, onStatus) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(target.hostname)) {
    throw new Error('R2 upload address is unavailable.');
  }
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const cancel = () => request.abort();
    request.open('PUT', url);
    request.timeout = 5 * 60 * 1000;
    request.setRequestHeader('Content-Type', 'video/mp4');
    request.upload.onprogress = event => {
      if (event.lengthComputable) onStatus(`Uploading video ${Math.floor(100 * event.loaded / event.total)}%…`);
    };
    request.onload = () => request.status >= 200 && request.status < 300
      ? resolve()
      : reject(new Error('R2 rejected this video upload. Please try again.'));
    request.onerror = () => reject(new Error('Could not reach R2. Please try again.'));
    request.ontimeout = () => reject(new Error('Video upload timed out. Please try again.'));
    request.onabort = () => reject(signal.reason || new Error('Video upload was canceled.'));
    signal.addEventListener('abort', cancel, { once: true });
    request.onloadend = () => signal.removeEventListener('abort', cancel);
    try {
      request.send(file);
    } catch (error) {
      signal.removeEventListener('abort', cancel);
      reject(error);
    }
  });
}

export async function uploadR2Video(file, { endpoint, maxBytes, onStatus, signal = AbortSignal.timeout(12 * 60 * 1000) }) {
  if (!isMp4OrMov(file)) throw new Error('Please choose an MP4 or MOV video.');
  if (!file.size || file.size > maxSourceBytes) throw new Error('Please choose a video up to 50 MB.');
  const { prepareVideo } = await import('./encode.js');
  const prepared = await prepareVideo(file, maxBytes, signal, onStatus);
  if (prepared.size <= 0 || prepared.size > maxBytes) {
    throw new Error('The compressed video is too large. Please choose a shorter clip.');
  }
  const command = action => fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
    signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
  }).then(jsonResponse);

  onStatus('Starting R2 upload…');
  const { url, receipt } = await command({ action: 'prepare', bytes: prepared.size });
  if (typeof url !== 'string' || typeof receipt !== 'string') throw new Error('R2 upload address is unavailable.');
  onStatus('Uploading video 0%…');
  await putVideo(prepared, url, signal, onStatus);
  onStatus('Confirming video on R2…');
  const result = await command({ action: 'complete', receipt });
  if (result.type !== 'video' || typeof result.url !== 'string' ||
      new URL(result.url).origin !== 'https://img.3654u.top') {
    throw new Error('R2 did not confirm a playable video address.');
  }
  return { url: result.url, type: 'video' };
}

export async function uploadReviewMedia(file, onStatus) {
  if (file.type.startsWith('video/') || isMp4OrMov(file)) {
    return uploadR2Video(file, { endpoint: '/api/review-video-upload', maxBytes: reviewLimit, onStatus });
  }
  if (!file.size || file.size > reviewLimit) throw new Error('Each image must be 10 MB or smaller.');
  onStatus('Uploading your image…');
  return jsonResponse(await fetch('/api/review-media', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
    signal: AbortSignal.timeout(65_000),
  }));
}
