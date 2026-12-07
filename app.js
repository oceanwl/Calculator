/**
 * Authentic iOS Calculator PWA + Hidden Clock Force & Silent Expression Peek
 *
 * 1. Secret Forced Result (One-Time Force):
 *    - Tap "C" or "AC" -> key in "[secret digits]" -> tap top-left Clock button.
 *    - Screen resets to "0" and Clock hands switch from 9am (9:00) to 3pm (3:00).
 *    - Next "=" outputs the forced number once, returns Clock to 9am, and reverts to normal math.
 *
 * 2. Silent Pre-Equals Notification (ntfy.sh):
 *    - Tap top-right Calculator button to toggle ON / OFF:
 *      - OFF: Calculator icon shows all 9 tiny dots (3 rows of 3).
 *      - ON:  Bottom row of dots disappears, showing 6 tiny dots (2 rows of 3).
 *    - Set/change your ntfy.sh topic right in the app: tap "C" or "AC", then press & hold
 *      the top-right Calculator button for ~1.5 seconds.
 *    - When ON, sends a silent push notification (e.g. "12 + 34 x 56") after a ~1.2s typing pause
 *      before "=" is pressed (and updates if more is typed, or flushes immediately if "=" is pressed quickly).
 */
(function () {
  "use strict";

  const LEGACY_STORAGE_KEY = "com.magic.calculator.forcedNumber";
  const STORAGE_KEY = "com.magic.calculator.oneTimeForcedNumber";
  const NOTIFY_ENABLED_KEY = "com.magic.calculator.notifyEnabled";
  const NTFY_TOPIC_KEY = "com.magic.calculator.ntfyTopic";
  const DEFAULT_NTFY_TOPIC = "calc-peek-194277";

  const MAX_INPUT_DIGITS = 15;
  const NOTIFY_DEBOUNCE_MS = 1200;

  // Clock SVG paths (44x44 pixel-aligned viewBox): 9am (normal) vs 3pm (secret code armed)
  const CLOCK_PATH_9AM = "M22 14V22H15";
  const CLOCK_PATH_3PM = "M22 14V22H29";

  // Calculator SVG paths (44x44 pixel-aligned viewBox): 9 dots (notify OFF) vs 6 dots (notify ON)
  const CALC_BASE_AND_6_DOTS =
    "M16.5 8H27.5A3.5 3.5 0 0 1 31 11.5V32.5A3.5 3.5 0 0 1 27.5 36H16.5A3.5 3.5 0 0 1 13 32.5V11.5A3.5 3.5 0 0 1 16.5 8Z" +
    "M16.75 11.5H27.25A1.25 1.25 0 0 1 28.5 12.75V15.75A1.25 1.25 0 0 1 27.25 17H16.75A1.25 1.25 0 0 1 15.5 15.75V12.75A1.25 1.25 0 0 1 16.75 11.5Z" +
    "M15.5 21.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M20.5 21.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M25.5 21.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M15.5 26a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M20.5 26a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M25.5 26a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z";

  const CALC_BOTTOM_ROW_3_DOTS =
    "M15.5 30.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M20.5 30.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z" +
    "M25.5 30.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z";

  const CALC_PATH_9_DOTS = CALC_BASE_AND_6_DOTS + CALC_BOTTOM_ROW_3_DOTS;
  const CALC_PATH_6_DOTS = CALC_BASE_AND_6_DOTS;

  const OP_TEXT_SYMBOL = {
    add: "+",
    subtract: "-",
    multiply: "x",
    divide: "/"
  };

  // Fixed-point BigInt arithmetic scaled by 10^18 for exact base-10 calculator math
  const DECIMALS = 18n;
  const SCALE = 10n ** DECIMALS;
  const DISPLAY_FRAC_LIMIT = 9;

  function parseScaled(str) {
    if (!str || str === "-" || str === "-0" || str === "0" || str === "0.") return 0n;
    const neg = str.startsWith("-");
    const unsigned = neg ? str.slice(1) : str;
    const parts = unsigned.split(".");
    const intPart = parts[0] || "0";
    const rawFrac = (parts[1] || "").slice(0, Number(DECIMALS));
    const paddedFrac = rawFrac.padEnd(Number(DECIMALS), "0");
    const combined = BigInt(intPart) * SCALE + BigInt(paddedFrac || "0");
    return neg ? -combined : combined;
  }

  function scaledToPlainString(scaled, maxFracDigits = DISPLAY_FRAC_LIMIT) {
    if (scaled === 0n) return "0";
    const neg = scaled < 0n;
    let abs = neg ? -scaled : scaled;

    const dropDigits = Number(DECIMALS) - maxFracDigits;
    if (dropDigits > 0) {
      const factor = 10n ** BigInt(dropDigits);
      abs = ((abs + factor / 2n) / factor) * factor;
    }

    const intPart = abs / SCALE;
    const fracVal = abs % SCALE;
    if (fracVal === 0n) {
      return intPart === 0n ? "0" : (neg ? "-" : "") + intPart.toString();
    }

    let fracStr = fracVal.toString().padStart(Number(DECIMALS), "0").slice(0, maxFracDigits);
    fracStr = fracStr.replace(/0+$/, "");
    if (!fracStr) {
      return intPart === 0n ? "0" : (neg ? "-" : "") + intPart.toString();
    }
    return (neg ? "-" : "") + intPart.toString() + "." + fracStr;
  }

  function evaluateBinary(op, lhs, rhs) {
    switch (op) {
      case "add":
        return lhs + rhs;
      case "subtract":
        return lhs - rhs;
      case "multiply": {
        const prod = lhs * rhs;
        const half = prod >= 0n ? SCALE / 2n : -(SCALE / 2n);
        return (prod + half) / SCALE;
      }
      case "divide": {
        if (rhs === 0n) return null;
        const num = lhs * SCALE * 10n;
        const quot10 = num / rhs;
        return quot10 >= 0n ? (quot10 + 5n) / 10n : (quot10 - 5n) / 10n;
      }
      default:
        return rhs;
    }
  }

  function opPrecedence(op) {
    return op === "multiply" || op === "divide" ? 2 : 1;
  }

  function addGroupingSeparators(digits) {
    const stripped = digits.replace(/^0+/, "") || "0";
    if (stripped.length <= 3) return stripped;
    return stripped.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function formatInputString(raw) {
    if (raw === "-0") return "-0";
    const neg = raw.startsWith("-");
    const unsigned = neg ? raw.slice(1) : raw;
    const hasDot = unsigned.includes(".");
    const [intPart = "0", fracPart = ""] = unsigned.split(".");

    const formattedInt =
      intPart.length > 1 && intPart.startsWith("0")
        ? intPart
        : addGroupingSeparators(intPart);

    const prefix = neg ? "-" : "";
    return hasDot ? `${prefix}${formattedInt}.${fracPart}` : `${prefix}${formattedInt}`;
  }

  function formatForcedOutput(raw) {
    const neg = raw.startsWith("-");
    const unsigned = neg ? raw.slice(1) : raw;
    if (unsigned.length > 1 && unsigned.startsWith("0") && !unsigned.startsWith("0.")) {
      return raw;
    }
    return formatInputString(raw);
  }

  function formatScaledValue(scaled) {
    if (scaled === 0n) return "0";
    const plain = scaledToPlainString(scaled, DISPLAY_FRAC_LIMIT);
    const unsigned = plain.startsWith("-") ? plain.slice(1) : plain;
    const intLen = unsigned.split(".")[0].length;
    if (intLen > MAX_INPUT_DIGITS) {
      const asNum = Number(plain);
      if (Number.isFinite(asNum)) {
        return asNum.toExponential(5).replace("+", "");
      }
    }
    return formatInputString(plain);
  }

  function sanitizeSecretDigits(raw) {
    const cleaned = raw.endsWith(".") ? raw.slice(0, -1) : raw;
    if (cleaned === "-0" || cleaned === "-" || cleaned === "") return "0";
    return cleaned;
  }

  class CalculatorEngine {
    constructor(storage, onSendNotification) {
      this.storage = storage || null;
      this.onSendNotification = onSendNotification || null;

      this.displayText = "0";
      this.activeOperation = null;
      this.showsClearEntry = false;

      this.expressionStack = [];
      this.currentInputString = "0";
      this.currentValue = 0n;
      this.isTypingNumber = false;
      this.isErrorState = false;

      this.lastOperation = null;
      this.lastOperand = null;

      // Arming states: "idle" | "cleared" | "entering"
      this.armingStage = "idle";
      this.secretDigits = "";

      this.forcedRawNumber = this._loadForcedNumber();
      this.notifyEnabled = this._loadNotifyEnabled();

      // Chronological expression tokens typed before "=" (e.g. [{type:"num", val:"12"}, {type:"op", val:"+"}, ...])
      this.expressionTokens = [];
      this.lastSentExpression = "";
      this._notifyTimer = null;
    }

    get isArmed() {
      return this.forcedRawNumber !== null;
    }

    _loadForcedNumber() {
      try {
        if (!this.storage) return null;
        this.storage.removeItem(LEGACY_STORAGE_KEY);
        const val = this.storage.getItem(STORAGE_KEY);
        return val && val.length > 0 ? val : null;
      } catch (_) {
        return null;
      }
    }

    _saveForcedNumber(val) {
      this.forcedRawNumber = val;
      try {
        if (!this.storage) return;
        if (val && val.length > 0) {
          this.storage.setItem(STORAGE_KEY, val);
        } else {
          this.storage.removeItem(STORAGE_KEY);
        }
      } catch (_) {}
    }

    _loadNotifyEnabled() {
      try {
        if (!this.storage) return false;
        return this.storage.getItem(NOTIFY_ENABLED_KEY) === "1";
      } catch (_) {
        return false;
      }
    }

    toggleNotifications() {
      this.notifyEnabled = !this.notifyEnabled;
      try {
        if (this.storage) {
          this.storage.setItem(NOTIFY_ENABLED_KEY, this.notifyEnabled ? "1" : "0");
        }
      } catch (_) {}

      if (!this.notifyEnabled) {
        this._cancelPendingNotification();
      } else {
        this._scheduleNotification();
      }
    }

    _cancelPendingNotification() {
      if (this._notifyTimer !== null) {
        clearTimeout(this._notifyTimer);
        this._notifyTimer = null;
      }
    }

    _clearExpressionTracking() {
      this._cancelPendingNotification();
      this.expressionTokens = [];
      this.lastSentExpression = "";
    }

    _syncCurrentNumberToken(rawNumber) {
      const cleaned = sanitizeSecretDigits(rawNumber);
      const len = this.expressionTokens.length;
      if (len === 0 || this.expressionTokens[len - 1].type === "op") {
        this.expressionTokens.push({ type: "num", val: cleaned });
      } else {
        this.expressionTokens[len - 1].val = cleaned;
      }
    }

    _pushOperatorToken(op) {
      const sym = OP_TEXT_SYMBOL[op] || "+";
      const len = this.expressionTokens.length;
      if (len === 0) {
        this.expressionTokens.push({ type: "num", val: sanitizeSecretDigits(this.currentInputString) });
        this.expressionTokens.push({ type: "op", val: sym });
      } else if (this.expressionTokens[len - 1].type === "op") {
        this.expressionTokens[len - 1].val = sym;
      } else {
        this.expressionTokens.push({ type: "op", val: sym });
      }
    }

    getFormattedExpression() {
      if (this.expressionTokens.length === 0) return "";
      return this.expressionTokens.map((t) => t.val).join(" ");
    }

    _scheduleNotification() {
      this._cancelPendingNotification();
      if (!this.notifyEnabled || !this.onSendNotification) return;

      const expr = this.getFormattedExpression();
      if (!expr || expr === this.lastSentExpression) return;

      this._notifyTimer = setTimeout(() => {
        this._notifyTimer = null;
        this._flushNotification();
      }, NOTIFY_DEBOUNCE_MS);
    }

    _flushNotification() {
      this._cancelPendingNotification();
      if (!this.notifyEnabled || !this.onSendNotification) return;

      const expr = this.getFormattedExpression();
      if (!expr || expr === this.lastSentExpression) return;

      this.lastSentExpression = expr;
      this.onSendNotification(expr);
    }

    _resetStateToZero() {
      this.expressionStack = [];
      this.currentInputString = "0";
      this.currentValue = 0n;
      this.isTypingNumber = false;
      this.isErrorState = false;
      this.activeOperation = null;
      this.showsClearEntry = false;
      this.lastOperation = null;
      this.lastOperand = null;
      this.displayText = "0";
    }

    _enterErrorState() {
      this._resetStateToZero();
      this.isErrorState = true;
      this.showsClearEntry = true;
      this.displayText = "Error";
    }

    _isEnteringLeadingZeroSecret() {
      return (
        this.armingStage === "entering" &&
        this.secretDigits.startsWith("0") &&
        !this.secretDigits.includes(".")
      );
    }

    clear() {
      if (this.showsClearEntry) {
        this.currentInputString = "0";
        this.currentValue = 0n;
        this.isTypingNumber = false;
        this.isErrorState = false;
        this.showsClearEntry = false;
        this.displayText = "0";

        if (this.expressionStack.length > 0) {
          this.activeOperation = this.expressionStack[this.expressionStack.length - 1].op;
          // Remove only the cleared entry token if mid-expression
          if (
            this.expressionTokens.length > 0 &&
            this.expressionTokens[this.expressionTokens.length - 1].type === "num"
          ) {
            this.expressionTokens.pop();
          }
          this._cancelPendingNotification();
        } else {
          this.lastOperation = null;
          this.lastOperand = null;
          this.activeOperation = null;
          this._clearExpressionTracking();
        }
      } else {
        this._resetStateToZero();
        this._clearExpressionTracking();
      }

      // Both "C" and "AC" activate secret code input
      this.armingStage = "cleared";
      this.secretDigits = "";
    }

    clock() {
      if (this.armingStage === "entering") {
        // Immediately lock in the secret code, cancel any peek notification, reset to "0", and switch clock to 3pm
        this._clearExpressionTracking();
        this._saveForcedNumber(sanitizeSecretDigits(this.secretDigits));
        this._resetStateToZero();
        this.armingStage = "idle";
        this.secretDigits = "";
      } else if (this.armingStage === "cleared") {
        // Allows canceling an unused armed code via C/AC -> Clock (returns clock to 9am)
        this._clearExpressionTracking();
        this._saveForcedNumber(null);
        this._resetStateToZero();
        this.armingStage = "idle";
        this.secretDigits = "";
      } else {
        this.armingStage = "idle";
      }
    }

    digit(d) {
      const ch = String(d);
      if (this.isErrorState) {
        this._resetStateToZero();
        this._clearExpressionTracking();
      }

      // If starting a brand new number after "=" (with no pending operator), reset previous expression tokens
      if (!this.isTypingNumber && this.expressionStack.length === 0) {
        this.expressionTokens = [];
        this.lastSentExpression = "";
      }

      this.activeOperation = null;
      this.showsClearEntry = true;

      if (!this.isTypingNumber) {
        this.currentInputString = ch;
        this.isTypingNumber = true;
      } else {
        const digitCount = this.currentInputString.replace(/\D/g, "").length;
        if (digitCount >= MAX_INPUT_DIGITS) return;

        if (this.currentInputString === "0") {
          if (this.armingStage === "cleared" || this._isEnteringLeadingZeroSecret()) {
            this.currentInputString += ch;
          } else {
            this.currentInputString = ch;
          }
        } else if (this.currentInputString === "-0") {
          this.currentInputString = "-" + ch;
        } else {
          this.currentInputString += ch;
        }
      }

      this.currentValue = parseScaled(this.currentInputString);
      this.displayText = formatInputString(this.currentInputString);

      if (this.armingStage === "cleared" || this.armingStage === "entering") {
        this.armingStage = "entering";
        this.secretDigits = this.currentInputString;
      } else {
        this.armingStage = "idle";
      }

      this._syncCurrentNumberToken(this.currentInputString);
      this._scheduleNotification();
    }

    decimal() {
      if (this.isErrorState) {
        this._resetStateToZero();
        this._clearExpressionTracking();
      }

      if (!this.isTypingNumber && this.expressionStack.length === 0) {
        this.expressionTokens = [];
        this.lastSentExpression = "";
      }

      this.activeOperation = null;
      this.showsClearEntry = true;

      if (!this.isTypingNumber) {
        this.currentInputString = "0.";
        this.currentValue = 0n;
        this.isTypingNumber = true;
      } else if (!this.currentInputString.includes(".")) {
        const digitCount = this.currentInputString.replace(/\D/g, "").length;
        if (digitCount >= MAX_INPUT_DIGITS) return;
        this.currentInputString += ".";
      }

      this.displayText = formatInputString(this.currentInputString);

      if (this.armingStage === "cleared" || this.armingStage === "entering") {
        this.armingStage = "entering";
        this.secretDigits = this.currentInputString;
      } else {
        this.armingStage = "idle";
      }

      this._syncCurrentNumberToken(this.currentInputString);
      this._scheduleNotification();
    }

    toggleSign() {
      if (this.isErrorState) {
        this._resetStateToZero();
        this._clearExpressionTracking();
      }

      if (this.isTypingNumber || this.activeOperation !== null) {
        if (!this.isTypingNumber) {
          this.currentInputString = "-0";
          this.currentValue = 0n;
          this.isTypingNumber = true;
          this.activeOperation = null;
        } else if (this.currentInputString.startsWith("-")) {
          this.currentInputString = this.currentInputString.slice(1);
        } else {
          this.currentInputString = "-" + this.currentInputString;
        }
        this.currentValue = parseScaled(this.currentInputString);
        this.displayText = formatInputString(this.currentInputString);
      } else {
        if (this.currentValue === 0n) {
          this.currentInputString = "-0";
          this.isTypingNumber = true;
          this.displayText = "-0";
        } else {
          this.currentValue = -this.currentValue;
          this.currentInputString = scaledToPlainString(this.currentValue);
          this.displayText = formatScaledValue(this.currentValue);
        }
      }

      if (this.armingStage === "cleared" || this.armingStage === "entering") {
        this.armingStage = "entering";
        this.secretDigits = this.currentInputString;
      } else {
        this.armingStage = "idle";
      }

      this._syncCurrentNumberToken(this.currentInputString);
      this._scheduleNotification();
    }

    percent() {
      if (this.isErrorState) return;
      this.armingStage = "idle";

      const hundred = 100n * SCALE;
      let result;
      const pending = this.expressionStack[this.expressionStack.length - 1];
      if (pending && (pending.op === "add" || pending.op === "subtract")) {
        const pct = evaluateBinary("divide", this.currentValue, hundred);
        result = evaluateBinary("multiply", pending.operand, pct);
      } else {
        result = evaluateBinary("divide", this.currentValue, hundred);
      }

      this.currentValue = result;
      this.currentInputString = scaledToPlainString(result);
      this.isTypingNumber = false;
      this.activeOperation = null;
      this.displayText = formatScaledValue(result);

      this._syncCurrentNumberToken(this.currentInputString);
      this._scheduleNotification();
    }

    operation(op) {
      this.armingStage = "idle";
      if (this.isErrorState) return;

      this._pushOperatorToken(op);
      this._scheduleNotification();

      if (this.isTypingNumber) {
        while (
          this.expressionStack.length > 0 &&
          opPrecedence(this.expressionStack[this.expressionStack.length - 1].op) >= opPrecedence(op)
        ) {
          const prev = this.expressionStack.pop();
          const evaluated = evaluateBinary(prev.op, prev.operand, this.currentValue);
          if (evaluated === null) {
            this._enterErrorState();
            return;
          }
          this.currentValue = evaluated;
        }

        this.expressionStack.push({ operand: this.currentValue, op });
        this.currentInputString = scaledToPlainString(this.currentValue);
        this.displayText = formatScaledValue(this.currentValue);
        this.isTypingNumber = false;
      } else if (this.expressionStack.length > 0) {
        this.expressionStack[this.expressionStack.length - 1].op = op;
      } else {
        this.expressionStack.push({ operand: this.currentValue, op });
      }

      this.lastOperation = null;
      this.lastOperand = null;
      this.activeOperation = op;
    }

    equals() {
      this.armingStage = "idle";
      this.secretDigits = "";

      // Flush any unsent pre-"=" expression if user pressed "=" before the 1.2s debounce elapsed,
      // then clear tracking for the next calculation.
      this._flushNotification();
      this._clearExpressionTracking();

      // 1) If armed, output the forced number once, revert to normal calculator, and return clock to 9am
      if (this.forcedRawNumber !== null) {
        const forced = this.forcedRawNumber;
        this._saveForcedNumber(null);

        this.expressionStack = [];
        this.isTypingNumber = false;
        this.isErrorState = false;
        this.activeOperation = null;
        this.lastOperation = null;
        this.lastOperand = null;

        this.currentValue = parseScaled(forced);
        this.currentInputString = forced;
        this.showsClearEntry = forced !== "0";
        this.displayText = formatForcedOutput(forced);
        return;
      }

      // 2) Standard iOS Calculator evaluation
      if (this.isErrorState) return;

      if (this.expressionStack.length > 0) {
        let rhs = this.currentValue;
        const top = this.expressionStack[this.expressionStack.length - 1];
        this.lastOperation = top.op;
        this.lastOperand = rhs;

        while (this.expressionStack.length > 0) {
          const pending = this.expressionStack.pop();
          const evaluated = evaluateBinary(pending.op, pending.operand, rhs);
          if (evaluated === null) {
            this._enterErrorState();
            return;
          }
          rhs = evaluated;
        }

        this.currentValue = rhs;
        this.currentInputString = scaledToPlainString(rhs);
        this.displayText = formatScaledValue(rhs);
        this.isTypingNumber = false;
        this.activeOperation = null;
      } else if (this.lastOperation && this.lastOperand !== null) {
        const evaluated = evaluateBinary(this.lastOperation, this.currentValue, this.lastOperand);
        if (evaluated === null) {
          this._enterErrorState();
          return;
        }
        this.currentValue = evaluated;
        this.currentInputString = scaledToPlainString(evaluated);
        this.displayText = formatScaledValue(evaluated);
        this.isTypingNumber = false;
        this.activeOperation = null;
      } else {
        this.isTypingNumber = false;
        this.activeOperation = null;
        this.displayText = formatScaledValue(this.currentValue);
      }
    }

    deleteLastDigit() {
      if (!this.isTypingNumber || this.isErrorState) return;

      if (
        this.currentInputString.length <= 1 ||
        (this.currentInputString.length === 2 && this.currentInputString.startsWith("-"))
      ) {
        this.currentInputString = "0";
        this.currentValue = 0n;
        this.isTypingNumber = false;
      } else {
        this.currentInputString = this.currentInputString.slice(0, -1);
        this.currentValue = parseScaled(this.currentInputString);
      }

      this.displayText = formatInputString(this.currentInputString);

      if (this.armingStage === "entering") {
        if (this.isTypingNumber) {
          this.secretDigits = this.currentInputString;
        } else {
          this.armingStage = "cleared";
          this.secretDigits = "";
        }
      }

      if (this.isTypingNumber) {
        this._syncCurrentNumberToken(this.currentInputString);
        this._scheduleNotification();
      } else {
        if (
          this.expressionTokens.length > 0 &&
          this.expressionTokens[this.expressionTokens.length - 1].type === "num"
        ) {
          this.expressionTokens.pop();
        }
        this._scheduleNotification();
      }
    }
  }

  // Export for automated testing if run outside browser
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { CalculatorEngine };
  }

  if (typeof document === "undefined") return;

  // --- Silent ntfy.sh Push Sender ---
  function getNtfyTopic() {
    try {
      const saved = window.localStorage.getItem(NTFY_TOPIC_KEY);
      return saved && saved.trim().length > 0 ? saved.trim() : DEFAULT_NTFY_TOPIC;
    } catch (_) {
      return DEFAULT_NTFY_TOPIC;
    }
  }

  function setNtfyTopic(newTopic) {
    try {
      const cleaned = (newTopic || "").trim();
      if (cleaned) {
        window.localStorage.setItem(NTFY_TOPIC_KEY, cleaned);
      }
    } catch (_) {}
  }

  function sendSilentNtfyNotification(expressionText) {
    const topic = getNtfyTopic();
    if (!topic) return;

    // p=2 sets ntfy priority=low (silent delivery with no sound/vibration on iOS & Android ntfy app);
    // plain text POST avoids CORS preflight overhead.
    const url = `https://ntfy.sh/${encodeURIComponent(topic)}?p=2`;
    fetch(url, {
      method: "POST",
      body: expressionText,
      keepalive: true
    }).catch(() => {});
  }

  // --- Browser / iOS Standalone UI Wiring ---
  const engine = new CalculatorEngine(window.localStorage, sendSilentNtfyNotification);
  const displayArea = document.getElementById("displayArea");
  const displayValue = document.getElementById("displayValue");
  const clearLabel = document.getElementById("clearLabel");
  const clearBtn = document.getElementById("clearBtn");
  const clockHands = document.getElementById("clockHands");
  const calcGlyphPath = document.getElementById("calcGlyphPath");
  const modeBtn = document.getElementById("modeBtn");
  const opButtons = Array.from(document.querySelectorAll('.calc-btn[data-key="op"]'));
  const interactiveButtons = Array.from(document.querySelectorAll(".calc-btn, .top-btn"));

  // Hidden probe to read exact evaluated env(safe-area-inset-*) values
  const safeProbe = document.createElement("div");
  safeProbe.style.cssText =
    "position:fixed;top:0;left:0;width:0;height:0;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden;";
  document.body.appendChild(safeProbe);

  function syncViewportHeight() {
    const isIOSStandalone =
      window.navigator.standalone === true ||
      (window.matchMedia &&
        window.matchMedia("(display-mode: standalone)").matches &&
        /iPhone|iPod|iPad/i.test(navigator.userAgent));
    const isPortraitPhone =
      window.screen &&
      window.screen.height > window.screen.width &&
      window.screen.width <= 500;

    const probeStyles = window.getComputedStyle(safeProbe);
    const safeTopPx = parseFloat(probeStyles.paddingTop) || 0;
    const safeBottomPx = parseFloat(probeStyles.paddingBottom) || 0;

    let h = window.visualViewport ? window.visualViewport.height : window.innerHeight;

    if (isIOSStandalone && isPortraitPhone) {
      const screenH = window.screen.height;
      if (safeTopPx > 0 || screenH - h <= 40) {
        h = Math.max(h, screenH);
      } else if (safeBottomPx > 0 && screenH - h > 70) {
        h = Math.min(screenH, h + safeBottomPx);
      } else {
        h = Math.max(h, document.documentElement.clientHeight);
      }
    }

    document.documentElement.style.setProperty("--app-height", `${Math.round(h)}px`);
  }

  function fitDisplayFont() {
    const text = engine.displayText;
    const len = text.length;
    let scale = 1.08;
    if (len === 7) scale = 0.94;
    else if (len === 8) scale = 0.84;
    else if (len === 9) scale = 0.75;
    else if (len >= 10) scale = Math.max(0.42, 0.75 * (9 / len));

    displayValue.style.fontSize = `calc(var(--btn-size) * ${scale.toFixed(3)})`;

    let guard = 0;
    while (displayValue.scrollWidth > displayValue.clientWidth && guard < 12) {
      const currentPx = parseFloat(window.getComputedStyle(displayValue).fontSize);
      if (currentPx <= 22) break;
      displayValue.style.fontSize = `${currentPx * 0.92}px`;
      guard += 1;
    }
  }

  function render() {
    displayValue.textContent = engine.displayText;
    clearLabel.textContent = engine.showsClearEntry ? "C" : "AC";
    clearBtn.setAttribute("aria-label", engine.showsClearEntry ? "Clear" : "All Clear");

    // Top-left Clock: 3pm when secret code is armed, 9am when normal
    if (clockHands) {
      clockHands.setAttribute("d", engine.isArmed ? CLOCK_PATH_3PM : CLOCK_PATH_9AM);
    }

    // Top-right Calculator: 6 dots when silent notification ON, 9 dots when OFF
    if (calcGlyphPath) {
      calcGlyphPath.setAttribute(
        "d",
        engine.notifyEnabled ? CALC_PATH_6_DOTS : CALC_PATH_9_DOTS
      );
    }

    for (const btn of opButtons) {
      const isActive = engine.activeOperation === btn.dataset.op;
      btn.classList.toggle("is-active", isActive);
    }

    fitDisplayFont();
  }

  function dispatchButton(btn) {
    const key = btn.dataset.key;
    switch (key) {
      case "clock":
        engine.clock();
        break;
      case "mode":
        engine.toggleNotifications();
        break;
      case "clear":
        engine.clear();
        break;
      case "digit":
        engine.digit(btn.dataset.digit);
        break;
      case "decimal":
        engine.decimal();
        break;
      case "toggleSign":
        engine.toggleSign();
        break;
      case "percent":
        engine.percent();
        break;
      case "op":
        engine.operation(btn.dataset.op);
        break;
      case "equals":
        engine.equals();
        break;
    }
    render();
  }

  // Secret long-press (1.5s) on top-right Calculator button right after C/AC to customize ntfy.sh topic
  let modeHoldTimer = null;
  let modeLongPressHandled = false;

  for (const btn of interactiveButtons) {
    if (btn === modeBtn) {
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        btn.classList.add("is-pressed");
        modeLongPressHandled = false;

        if (engine.armingStage === "cleared") {
          modeHoldTimer = setTimeout(() => {
            modeHoldTimer = null;
            modeLongPressHandled = true;
            btn.classList.remove("is-pressed");
            const entered = window.prompt("ntfy.sh topic name:", getNtfyTopic());
            if (entered !== null && entered.trim().length > 0) {
              setNtfyTopic(entered);
            }
          }, 1500);
        }
      });

      const finishModePress = (shouldToggle) => {
        if (modeHoldTimer !== null) {
          clearTimeout(modeHoldTimer);
          modeHoldTimer = null;
        }
        const wasPressed = btn.classList.contains("is-pressed");
        btn.classList.remove("is-pressed");
        if (shouldToggle && wasPressed && !modeLongPressHandled) {
          dispatchButton(btn);
        }
      };

      btn.addEventListener("pointerup", () => finishModePress(true));
      btn.addEventListener("pointercancel", () => finishModePress(false));
      btn.addEventListener("pointerleave", () => finishModePress(false));
      btn.addEventListener("click", (e) => {
        if (e.detail === 0) dispatchButton(btn);
      });
      continue;
    }

    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      btn.classList.add("is-pressed");
      dispatchButton(btn);
    });

    const release = () => btn.classList.remove("is-pressed");
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("pointerleave", release);
    btn.addEventListener("click", (e) => {
      if (e.detail === 0) {
        dispatchButton(btn);
      }
    });
  }

  // Native iOS swipe left/right across display to backspace last typed digit
  let swipeStartX = null;
  let swipeStartY = null;
  let swipeTriggered = false;

  displayArea.addEventListener("pointerdown", (e) => {
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
    swipeTriggered = false;
  });

  displayArea.addEventListener("pointermove", (e) => {
    if (swipeStartX === null || swipeTriggered) return;
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    if (Math.abs(dx) > 28 && Math.abs(dx) > Math.abs(dy)) {
      swipeTriggered = true;
      engine.deleteLastDigit();
      render();
    }
  });

  const endSwipe = () => {
    swipeStartX = null;
    swipeStartY = null;
    swipeTriggered = false;
  };
  displayArea.addEventListener("pointerup", endSwipe);
  displayArea.addEventListener("pointercancel", endSwipe);

  // Prevent iOS Safari pinch-to-zoom, rubber-band scroll & double-tap zoom gestures in standalone mode
  document.addEventListener("gesturestart", (e) => e.preventDefault());
  document.addEventListener("dblclick", (e) => e.preventDefault());
  document.addEventListener(
    "touchmove",
    (e) => {
      if (!e.target.closest("#displayArea")) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  // Desktop keyboard support for testing
  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key >= "0" && e.key <= "9") {
      engine.digit(e.key);
    } else if (e.key === ".") {
      engine.decimal();
    } else if (e.key === "+") {
      engine.operation("add");
    } else if (e.key === "-") {
      engine.operation("subtract");
    } else if (e.key === "*") {
      engine.operation("multiply");
    } else if (e.key === "/") {
      e.preventDefault();
      engine.operation("divide");
    } else if (e.key === "Enter" || e.key === "=") {
      e.preventDefault();
      engine.equals();
    } else if (e.key === "Escape") {
      engine.clear();
    } else if (e.key === "Backspace") {
      engine.deleteLastDigit();
    } else if (e.key === "%") {
      engine.percent();
    } else {
      return;
    }
    render();
  });

  const handleViewportChange = () => {
    syncViewportHeight();
    fitDisplayFont();
  };
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("orientationchange", handleViewportChange);
  window.addEventListener("pageshow", handleViewportChange);
  window.addEventListener("load", handleViewportChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", handleViewportChange);
  }

  // Register Offline Service Worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  syncViewportHeight();
  render();
  window.requestAnimationFrame(handleViewportChange);
})();
