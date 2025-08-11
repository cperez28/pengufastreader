// Pengu Fast Reader - RSVP-only version
// Minimal code focusing solely on RSVP rapid serial visual presentation.
// It provides file loading, tokenization, playback controls, WPM, chunk and font size adjustments,
// progress bar navigation, pause on key tokens, and dark mode persistence.

// Helper functions to select elements and escape HTML
function $(sel) { return document.querySelector(sel); }
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, m => {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return map[m];
  });
}

// Tokenize text into RSVP tokens. Each token has a word, type and boundary properties.
// type: 'number' if starting with a digit; 'define' if matches definitional verbs; 'normal' otherwise.
// boundary: 'sentenceEnd' if token ends a sentence (.,!,?); 'minor' if ends minor punctuation (,:;); 'none' otherwise.
function tokenizeForRSVP(text) {
  // Split text into tokens: words and punctuation. Flatten and remove empties.
  const words = text.split(/\s+/).filter(Boolean).flatMap(w => w.match(/\w+|[^\s\w]+/g) || []);
  return words.map(w => {
    // Determine token type: number > define > proper noun > long word > normal
    let type = 'normal';
    if (/^\d/.test(w)) {
      type = 'number';
    } else if (/^(es|son|se|define|denomina|definici[oó]n)$/i.test(w)) {
      type = 'define';
    } else {
      const isProper = /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+$/.test(w) && !/^(El|La|Los|Las|Un|Una|Uno|Al|Del|De)$/i.test(w);
      const isLong = w.length >= 12;
      if (isProper) {
        type = 'proper';
      } else if (isLong) {
        type = 'long';
      }
    }
    const boundary = /[.!?]$/.test(w) ? 'sentenceEnd' :
      /[,:;]$/.test(w) ? 'minor' : 'none';
    return { w, type, boundary };
  });
}

// Split text into sentences for full-sentence RSVP mode.
function splitSentences(text) {
  const re = /(?<!\b(?:Sr|Sra|Dr|Dra|Ing|Lic|p\.e|etc|e\.g|i\.e))[.!?]+\s+(?=[A-ZÁÉÍÓÚÑ])/g;
  return text.replace(/\s+/g, ' ').split(re).reduce((acc, cur) => {
    if (/[.!?]/.test(cur) && acc.length) {
      acc[acc.length - 1] += cur;
    } else if (cur.trim()) {
      acc.push(cur.trim());
    }
    return acc;
  }, []);
}

// Extract text from a PDF file using pdf.js
async function extractPDF(file) {
  const url = URL.createObjectURL(file);
  const pdf = await pdfjsLib.getDocument({ url }).promise;
  let full = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const strings = content.items.map(it => it.str);
    full += strings.join(' ') + '\n';
  }
  URL.revokeObjectURL(url);
  return full;
}

// Global application state
const app = {
  rawText: '',
  rsvp: {
    tokens: [],
    pos: 0,
    timer: null,
    playing: false,
    wpm: 300,
    chunk: 2,
    pauseOnKey: true,
    fontScale: 0, // relative scale factor for font size
    accelInterval: null // interval id for speed ramping
  }
};

// DOM references for RSVP controls and metrics
const fileInput = $('#fileInput');
const welcome = $('#welcome');
const rsvpOverlay = $('#rsvpOverlay');
const rsvpWord = $('#rsvpWord');
const wpmCtrl = $('#wpmCtrl');
const chunkCtrl = $('#chunkCtrl');
const pauseKeyCtrl = $('#pauseKeyCtrl');
const rsvpPlay = $('#rsvpPlay');
const rsvpPause = $('#rsvpPause');
const rsvpBack = $('#rsvpBack');
const rsvpFwd = $('#rsvpFwd');
const rsvpClose = $('#rsvpClose');
const wpmMinus = $('#wpmMinus');
const wpmPlus = $('#wpmPlus');
const fontMinus = $('#fontMinus');
const fontPlus = $('#fontPlus');
const progressBar = $('#progressBar');
const rsvpProgress = $('#rsvpProgress');
const percentRead = $('#percentRead');
const wpmDisplay = $('#wpm');
const timeRemaining = $('#timeRemaining');
const darkModeToggle = $('#darkModeToggle');
const accelCtrl = $('#accelCtrl');
const rsvpContext = $('#rsvpContext');

// Prepare RSVP after loading raw text
function prepareRSVP() {
  app.rsvp.tokens = tokenizeForRSVP(app.rawText);
  app.rsvp.pos = 0;
  if (welcome) welcome.style.display = 'none';
  percentRead.textContent = '0%';
  wpmDisplay.textContent = `${app.rsvp.wpm} WPM`;
  timeRemaining.textContent = formatTimeRemaining();
  openRSVP();
}

// Open RSVP overlay
function openRSVP() {
  rsvpOverlay.classList.remove('hidden');
  rsvpWord.style.fontSize = '';
  rsvpWord.style.transform = '';
  renderRSVPWord();
}

// Close RSVP overlay and stop playback
function closeRSVP() {
  rsvpOverlay.classList.add('hidden');
  clearTimeout(app.rsvp.timer);
  app.rsvp.timer = null;
  app.rsvp.playing = false;
  if (app.rsvp.accelInterval) {
    clearInterval(app.rsvp.accelInterval);
    app.rsvp.accelInterval = null;
  }
}

// Render the current chunk or sentence in the RSVP overlay
function renderRSVPWord() {
  const tokens = app.rsvp.tokens;
  if (!tokens.length) {
    rsvpWord.textContent = '—';
    return;
  }
  let slice = [];
  if (app.rsvp.chunk === 'sent') {
    let i = app.rsvp.pos;
    while (i < tokens.length && slice.length < 50) {
      slice.push(tokens[i]);
      const b = tokens[i].boundary;
      i++;
      if (b === 'sentenceEnd') break;
    }
  } else {
    const n = typeof app.rsvp.chunk === 'number' ? app.rsvp.chunk : parseInt(app.rsvp.chunk, 10) || 1;
    slice = tokens.slice(app.rsvp.pos, app.rsvp.pos + n);
  }
  if (!slice.length) {
    rsvpWord.textContent = '—';
    return;
  }
  const html = slice.map((tok, wordIndex) => {
    // Build class string based on token type
    let cls = 'token';
    if (tok.type === 'number') cls += ' number';
    else if (tok.type === 'define') cls += ' define';
    else if (tok.type === 'proper') cls += ' proper';
    else if (tok.type === 'long') cls += ' long';
    const chars = Array.from(tok.w);
    let pivotIdx = null;
    if (wordIndex === 0) {
      const len = chars.length;
      if (len <= 1) pivotIdx = 0;
      else if (len <= 5) pivotIdx = 1;
      else if (len <= 9) pivotIdx = 2;
      else if (len <= 13) pivotIdx = 3;
      else pivotIdx = 4;
      pivotIdx = Math.min(pivotIdx, len - 1);
    }
    const parts = chars.map((ch, i) => {
      const esc = escapeHtml(ch);
      if (pivotIdx !== null && i === pivotIdx) {
        return `<span class="pivot">${esc}</span>`;
      }
      return esc;
    }).join('');
    return `<span class="${cls}">${parts}</span>`;
  }).join(' ');
  rsvpWord.innerHTML = html;
  // Context preview: show a few words before and after the current slice
  if (rsvpContext) {
    const ctxPrev = [];
    let idxPrev = app.rsvp.pos - 1;
    for (let i = 0; i < 3 && idxPrev >= 0; i++, idxPrev--) {
      ctxPrev.unshift(tokens[idxPrev].w);
    }
    const ctxNext = [];
    let idxNext = app.rsvp.pos + slice.length;
    for (let i = 0; i < 3 && idxNext < tokens.length; i++, idxNext++) {
      ctxNext.push(tokens[idxNext].w);
    }
    let contextString = '';
    if (ctxPrev.length) contextString += ctxPrev.join(' ') + ' … ';
    contextString += ctxNext.join(' ');
    rsvpContext.textContent = contextString.trim();
  }
  let size = parseFloat(getComputedStyle(rsvpWord).fontSize);
  const min = 32;
  const fits = () => rsvpWord.scrollWidth <= rsvpWord.clientWidth + 1;
  while (size > min && !fits()) {
    size -= 2;
    rsvpWord.style.fontSize = size + 'px';
  }
  const scale = 1 + app.rsvp.fontScale * 0.15;
  rsvpWord.style.transform = `scale(${scale})`;
  const pct = Math.min(100, Math.round(100 * app.rsvp.pos / tokens.length));
  rsvpProgress.style.width = pct + '%';
  percentRead.textContent = pct + '%';
  wpmDisplay.textContent = `${app.rsvp.wpm} WPM`;
  timeRemaining.textContent = formatTimeRemaining();
}

// Start RSVP playback
function playRSVP() {
  if (app.rsvp.playing) return;
  app.rsvp.playing = true;
  // Start speed ramping if enabled
  if (accelCtrl && accelCtrl.checked) {
    if (app.rsvp.accelInterval) clearInterval(app.rsvp.accelInterval);
    app.rsvp.accelInterval = setInterval(() => {
      const step = parseInt(wpmCtrl.step || '10', 10) || 10;
      const max = parseInt(wpmCtrl.max || '900', 10);
      let newWpm = Math.min(app.rsvp.wpm + step, max);
      if (newWpm !== app.rsvp.wpm) {
        app.rsvp.wpm = newWpm;
        wpmCtrl.value = newWpm;
        wpmCtrl.dispatchEvent(new Event('input'));
      }
    }, 30000);
  }
  const step = () => {
    const tokens = app.rsvp.tokens;
    if (app.rsvp.pos >= tokens.length) {
      rsvpPause.click();
      return;
    }
    renderRSVPWord();
    let slice = [];
    if (app.rsvp.chunk === 'sent') {
      let i = app.rsvp.pos;
      while (i < tokens.length && slice.length < 50) {
        slice.push(tokens[i]);
        const b = tokens[i].boundary;
        i++;
        if (b === 'sentenceEnd') break;
      }
    } else {
      const n = typeof app.rsvp.chunk === 'number' ? app.rsvp.chunk : parseInt(app.rsvp.chunk, 10) || 1;
      slice = tokens.slice(app.rsvp.pos, app.rsvp.pos + n);
    }
    const chunkCount = slice.length;
    const base = 60000 / Math.max(50, app.rsvp.wpm);
    let delay = base * chunkCount * 0.9;
    const hasKey = slice.some(t => (t.type === 'number' || t.type === 'define'));
    const hasEnd = slice.some(t => t.boundary === 'sentenceEnd');
    const hasMinor = slice.some(t => t.boundary === 'minor');
    if (hasKey && app.rsvp.pauseOnKey) delay *= 1.6;
    if (hasMinor) delay *= 1.3;
    if (hasEnd) delay *= 2.2;
    app.rsvp.pos += chunkCount;
    clearTimeout(app.rsvp.timer);
    app.rsvp.timer = setTimeout(step, delay);
  };
  step();
}

// Format remaining time estimate
function formatTimeRemaining() {
  const remaining = app.rsvp.tokens.length - app.rsvp.pos;
  if (!remaining) return '0 s';
  const baseMs = 60000 / Math.max(50, app.rsvp.wpm);
  const ms = remaining * baseMs;
  const sec = Math.round(ms / 1000);
  const min = Math.floor(sec / 60);
  const s = sec % 60;
  if (min > 0) {
    return `${min}:${String(s).padStart(2, '0')} min`;
  }
  return `${s} s`;
}

// Update font scaling factor and apply to current word
function updateFontScale() {
  const scale = 1 + app.rsvp.fontScale * 0.15;
  rsvpWord.style.transform = `scale(${scale})`;
}

// Set up event listeners for controls
fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  let text = '';
  try {
    if (ext === 'txt' || ext === 'md') {
      text = await file.text();
    } else if (ext === 'pdf') {
      text = await extractPDF(file);
    } else if (ext === 'docx') {
      const buf = await file.arrayBuffer();
      const res = await window.mammoth.convertToHtml({ arrayBuffer: buf });
      const div = document.createElement('div');
      div.innerHTML = res.value;
      text = div.innerText;
    } else {
      alert('Formato no soportado.');
      return;
    }
  } catch (err) {
    console.error(err);
    alert('Error al leer el archivo.');
    return;
  }
  app.rawText = text;
  prepareRSVP();
});

wpmCtrl.addEventListener('input', () => {
  app.rsvp.wpm = +wpmCtrl.value;
  wpmDisplay.textContent = `${app.rsvp.wpm} WPM`;
  if (app.rsvp.playing) {
    clearTimeout(app.rsvp.timer);
    playRSVP();
  }
});
wpmMinus.addEventListener('click', () => {
  const step = parseInt(wpmCtrl.step, 10) || 10;
  wpmCtrl.value = Math.max(wpmCtrl.min, +wpmCtrl.value - step);
  wpmCtrl.dispatchEvent(new Event('input'));
});
wpmPlus.addEventListener('click', () => {
  const step = parseInt(wpmCtrl.step, 10) || 10;
  wpmCtrl.value = Math.min(wpmCtrl.max, +wpmCtrl.value + step);
  wpmCtrl.dispatchEvent(new Event('input'));
});

chunkCtrl.addEventListener('change', () => {
  const val = chunkCtrl.value;
  if (val === 'sent') {
    app.rsvp.chunk = 'sent';
  } else {
    const n = parseInt(val, 10);
    app.rsvp.chunk = isNaN(n) ? 1 : n;
  }
});
pauseKeyCtrl.addEventListener('change', () => {
  app.rsvp.pauseOnKey = pauseKeyCtrl.checked;
});

// Accelerated speed ramping toggle
if (accelCtrl) {
  accelCtrl.addEventListener('change', () => {
    // If turning off acceleration, clear interval
    if (!accelCtrl.checked && app.rsvp.accelInterval) {
      clearInterval(app.rsvp.accelInterval);
      app.rsvp.accelInterval = null;
    }
    // If turning on acceleration and currently playing, start ramping
    if (accelCtrl.checked && app.rsvp.playing) {
      if (app.rsvp.accelInterval) clearInterval(app.rsvp.accelInterval);
      app.rsvp.accelInterval = setInterval(() => {
        const step = parseInt(wpmCtrl.step || '10', 10) || 10;
        const max = parseInt(wpmCtrl.max || '900', 10);
        const newWpm = Math.min(app.rsvp.wpm + step, max);
        if (newWpm !== app.rsvp.wpm) {
          app.rsvp.wpm = newWpm;
          wpmCtrl.value = newWpm;
          wpmCtrl.dispatchEvent(new Event('input'));
        }
      }, 30000);
    }
  });
}
fontMinus.addEventListener('click', () => {
  app.rsvp.fontScale = Math.max(-5, app.rsvp.fontScale - 0.5);
  updateFontScale();
});
fontPlus.addEventListener('click', () => {
  app.rsvp.fontScale = Math.min(5, app.rsvp.fontScale + 0.5);
  updateFontScale();
});
rsvpPlay.addEventListener('click', playRSVP);
rsvpPause.addEventListener('click', () => {
  clearTimeout(app.rsvp.timer);
  app.rsvp.timer = null;
  app.rsvp.playing = false;
  if (app.rsvp.accelInterval) {
    clearInterval(app.rsvp.accelInterval);
    app.rsvp.accelInterval = null;
  }
});
rsvpBack.addEventListener('click', () => {
  app.rsvp.pos = Math.max(0, app.rsvp.pos - 5);
  clearTimeout(app.rsvp.timer);
  app.rsvp.playing = false;
  if (app.rsvp.accelInterval) {
    clearInterval(app.rsvp.accelInterval);
    app.rsvp.accelInterval = null;
  }
  renderRSVPWord();
});
rsvpFwd.addEventListener('click', () => {
  app.rsvp.pos = Math.min(app.rsvp.tokens.length - 1, app.rsvp.pos + 5);
  clearTimeout(app.rsvp.timer);
  app.rsvp.playing = false;
  if (app.rsvp.accelInterval) {
    clearInterval(app.rsvp.accelInterval);
    app.rsvp.accelInterval = null;
  }
  renderRSVPWord();
});
rsvpClose.addEventListener('click', closeRSVP);

// Progress bar click to jump to position
progressBar.addEventListener('click', (e) => {
  const rect = progressBar.getBoundingClientRect();
  const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  app.rsvp.pos = Math.floor(pct * app.rsvp.tokens.length);
  clearTimeout(app.rsvp.timer);
  app.rsvp.playing = false;
  renderRSVPWord();
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (rsvpOverlay.classList.contains('hidden')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (app.rsvp.playing) {
      rsvpPause.click();
    } else {
      rsvpPlay.click();
    }
  }
  if (e.key === 'j') {
    rsvpBack.click();
  }
  if (e.key === 'l') {
    rsvpFwd.click();
  }
  if (e.key === 'Escape') {
    closeRSVP();
  }
});

// Dark mode persistence
const savedDark = localStorage.getItem('pengu-dark');
if (savedDark === 'true') {
  document.body.classList.add('dark');
  if (darkModeToggle) darkModeToggle.checked = true;
}
darkModeToggle.addEventListener('change', () => {
  document.body.classList.toggle('dark', darkModeToggle.checked);
  localStorage.setItem('pengu-dark', darkModeToggle.checked);
});

// Register service worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
