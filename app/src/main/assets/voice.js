// CampusCast voice input.
//
// Adds a microphone button to a text field. The words that the browser's speech recognition hears
// are placed in the field - they are never submitted automatically - so the person can read and
// edit them first. It uses the Web Speech API (Chrome, Edge, Safari). Where that is missing, or the
// microphone is blocked, a clear message is shown and the field keeps working with the keyboard.
//
// Microphone permission: the browser asks the first time recognition starts. If the person says no
// (or has blocked the site before), the recognizer reports a "not-allowed" error, which is shown as
// the "microphone blocked" message below. Nothing is recorded or stored by CampusCast itself.
(function() {
  // Inside the Android app the WebView has no Web Speech API, so MainActivity.kt offers the phone's own
  // speech recognizer as window.AndroidSpeech (Android then shows its own microphone permission dialog).
  // NativeRecognition gives it the same shape as the browser API, so the code below is the same for both.
  const NATIVE = !!(window.AndroidSpeech && typeof window.AndroidSpeech.start === 'function');
  let nativeActive = null;
  function NativeRecognition() {}
  NativeRecognition.prototype.start = function() {
    nativeActive = this;
    window.AndroidSpeech.start(this.lang || '');
  };
  NativeRecognition.prototype.stop = function() { window.AndroidSpeech.stop(); };
  NativeRecognition.prototype.abort = function() { window.AndroidSpeech.cancel(); };
  // The app calls this with { type: 'start' | 'result' | 'error' | 'end', text, isFinal, error }.
  window.campusSpeechEvent = function(event) {
    const rec = nativeActive;
    if (!rec || !event) return;
    if (event.type === 'start' && rec.onstart) rec.onstart();
    else if (event.type === 'result' && rec.onresult) {
      rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: event.text || '' }], { isFinal: !!event.isFinal })] });
    } else if (event.type === 'error' && rec.onerror) rec.onerror({ error: event.error });
    else if (event.type === 'end') {
      nativeActive = null;
      if (rec.onend) rec.onend();
    }
  };

  const Recognition = NATIVE ? NativeRecognition : (window.SpeechRecognition || window.webkitSpeechRecognition);

  const MESSAGES = {
    unsupported: "Voice input isn't supported in this browser. Type your search instead, or open CampusCast in Chrome, Edge or Safari.",
    asking: NATIVE ? 'Waiting for microphone permission… choose Allow in the Android prompt.'
      : 'Waiting for microphone permission… choose Allow in the browser prompt.',
    stillWaiting: NATIVE ? "Still waiting for the microphone. If no prompt appeared, check CampusCast's permissions in Android Settings, or type instead."
      : 'Still waiting for the microphone. If no permission prompt appeared, check the padlock icon beside the address, or type instead.',
    listening: 'Listening… speak now.',
    denied: NATIVE ? 'Microphone access is blocked. Open Android Settings > Apps > CampusCast > Permissions, allow Microphone, then try again. You can still type.'
      : 'Microphone access is blocked. Allow the microphone for this site in your browser settings (the padlock icon beside the address), then try again. You can still type.',
    insecure: 'Voice input only works on a secure page (https:// or localhost). Open CampusCast from its https:// address, or type instead.',
    busy: 'The speech service is busy. Try again in a moment, or type instead.',
    noService: 'This phone has no speech recognition service available. Install or enable the Google app, or type instead.',
    noSpeech: 'No speech was heard. Check that your microphone is on and try again, or type instead.',
    noMic: 'No microphone was found. Connect one and try again, or type instead.',
    network: 'Voice input needs an internet connection to recognise speech. Check your connection and try again, or type instead.',
    language: "This browser can't recognise speech in your language. Type instead.",
    nothing: "I didn't catch that. Tap the microphone to try again, or type instead.",
    stopped: 'Voice input stopped. Tap the microphone to try again, or type instead.',
    typing: 'Voice input stopped. You can keep typing.'
  };

  const WAIT_HINT_MS = 8000;   // remind the person if the permission prompt never answers
  const STOP_FAILSAFE_MS = 3000; // give up waiting for a stopped recognizer to report that it ended

  // input: the text field, button: the microphone button, status: an element for messages.
  // options.submitLabel: the name of the form's submit button, used in the success message.
  function setupVoiceInput(input, button, status, options) {
    const submitLabel = (options && options.submitLabel) || 'Search';
    let recognition = null;
    let state = 'idle'; // idle -> asking (waiting for permission) -> listening -> stopping -> idle
    let heard = '';
    let failed = false;     // an error message is already on screen
    let cancelled = false;  // the person typed or submitted, so do not touch the field
    let waitTimer = null;
    let stopTimer = null;

    function show(kind, text) {
      status.hidden = false;
      status.className = 'voice-status ' + kind;
      status.textContent = text; // textContent, never innerHTML: spoken text is not trusted
    }

    function setActive(active) {
      const label = active ? 'Stop listening' : 'Search by voice';
      button.classList.toggle('listening', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.setAttribute('aria-label', label);
      button.title = label;
    }

    if (!Recognition) {
      // Keep the button visible so the person understands why it does nothing, and say so up front.
      button.classList.add('unsupported');
      button.setAttribute('aria-disabled', 'true');
      button.addEventListener('click', function() { show('info', MESSAGES.unsupported); });
      show('info', MESSAGES.unsupported);
      return;
    }

    function clean(text) {
      return text.replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '');
    }

    function errorMessage(code) {
      switch (code) {
        case 'not-allowed':
        case 'service-not-allowed': return MESSAGES.denied;
        case 'no-speech': return MESSAGES.noSpeech;
        case 'audio-capture': return MESSAGES.noMic;
        case 'network': return MESSAGES.network;
        case 'language-not-supported': return MESSAGES.language;
        case 'busy': return MESSAGES.busy;
        case 'service-unavailable': return MESSAGES.noService;
        default: return 'Voice input stopped because of an error (' + code + '). Try again, or type instead.';
      }
    }

    // Runs when recognition has ended (or the failsafe in stopListening gave up waiting for that).
    function finish() {
      clearTimeout(waitTimer);
      clearTimeout(stopTimer);
      const text = clean(heard);
      const stoppedByPerson = state === 'stopping';
      recognition = null;
      state = 'idle';
      setActive(false);
      if (failed || cancelled) return;
      if (!text) {
        show('info', stoppedByPerson ? MESSAGES.stopped : MESSAGES.nothing);
        return;
      }
      // Put the words in the field (editable, not submitted) and hand the keyboard to the person.
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true })); // lets the page clear old results
      input.focus();
      try { input.setSelectionRange(text.length, text.length); } catch (error) { /* not supported */ }
      show('success', 'Heard “' + text + '”. Edit it if needed, then press ' + submitLabel + '.');
    }

    function stopListening(reason) {
      if (!recognition) return;
      cancelled = reason === 'typing';
      state = 'stopping';
      clearTimeout(waitTimer);
      try { recognition.stop(); } catch (error) { /* already stopped */ }
      stopTimer = setTimeout(function() {
        if (state !== 'stopping' || !recognition) return;
        try { recognition.abort(); } catch (error) { /* ignore */ }
        finish();
      }, STOP_FAILSAFE_MS);
    }

    function startListening() {
      heard = '';
      failed = false;
      cancelled = false;
      const rec = new Recognition();
      recognition = rec;
      rec.lang = document.documentElement.lang || navigator.language || 'en-US';
      rec.continuous = false;      // one phrase is enough for a search
      rec.interimResults = true;   // show what is being heard while speaking
      rec.maxAlternatives = 1;

      // Each handler ignores events from a recognizer that has already been released.
      rec.onstart = function() {
        if (recognition !== rec) return;
        clearTimeout(waitTimer);
        state = 'listening';
        show('listening', MESSAGES.listening);
      };
      rec.onresult = function(event) {
        if (recognition !== rec) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) heard += result[0].transcript + ' ';
          else interim += result[0].transcript;
        }
        const preview = clean(heard + interim);
        if (preview && !cancelled) show('listening', 'Listening… “' + preview + '”');
      };
      rec.onerror = function(event) {
        if (recognition !== rec) return;
        if (event.error === 'aborted') return; // we stopped it ourselves
        failed = true;
        clearTimeout(waitTimer);
        if (!cancelled) show('error', errorMessage(event.error));
      };
      rec.onend = function() {
        if (recognition !== rec) return;
        finish();
      };

      state = 'asking';
      setActive(true);
      show('asking', MESSAGES.asking);
      try {
        rec.start(); // the browser asks for the microphone here the first time
        waitTimer = setTimeout(function() {
          if (state === 'asking' && recognition === rec) show('asking', MESSAGES.stillWaiting);
        }, WAIT_HINT_MS);
      } catch (error) {
        recognition = null;
        state = 'idle';
        setActive(false);
        show('error', errorMessage(error && error.name ? error.name : 'start-failed'));
      }
    }

    button.addEventListener('click', function() {
      // Browsers refuse the microphone on pages that are not secure, without showing any prompt.
      if (state === 'idle' && !NATIVE && window.isSecureContext === false) {
        show('error', MESSAGES.insecure);
        return;
      }
      if (state === 'idle') startListening();
      else if (state === 'asking' || state === 'listening') stopListening('button');
    });

    // Typing or submitting always wins: stop listening so spoken words never overwrite the person's text.
    input.addEventListener('input', function() {
      if (state === 'asking' || state === 'listening') {
        stopListening('typing');
        show('info', MESSAGES.typing);
      }
    });
    if (input.form) {
      input.form.addEventListener('submit', function() {
        if (state === 'asking' || state === 'listening') stopListening('typing');
      });
    }
    // Do not leave the microphone open in the background.
    window.addEventListener('pagehide', function() {
      if (recognition) {
        cancelled = true;
        try { recognition.abort(); } catch (error) { /* ignore */ }
      }
    });
  }

  // The Today page search field.
  const input = document.getElementById('home-search-input');
  const button = document.getElementById('voice-button');
  const status = document.getElementById('voice-status');
  if (input && button && status) setupVoiceInput(input, button, status, { submitLabel: 'Search' });
})();
