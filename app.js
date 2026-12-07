/**
 * Authentic iOS Calculator PWA + Hidden Clock Force Engine
 *
 * Secret Sequence (One-Time Force):
 *   1) Tap "AC" (if "C" is shown, tap "C" then "AC")
 *   2) Key in "[fixed digits of numbers]" (up to 15 digits; supports decimals, negatives, leading zeros)
 *   3) Tap the top-left Clock button
 *   4) Tap "=" (or Enter) -> silently resets screen to "0", arms the forced number,
 *      and switches the Clock icon hands from 9am (9:00) to 3pm (3:00).
 *
 * When the next calculation is completed with "=" / Enter, it displays the forced number once,
 * switches the Clock icon back to 9am (9:00), and immediately reverts to a normal calculator.
 */
(function () {
  "use strict";

  const LEGACY_STORAGE_KEY = "com.magic.calculator.forcedNumber";
  const STORAGE_KEY = "com.magic.calculator.oneTimeForcedNumber";
  const MAX_INPUT_DIGITS = 15;

  // Clock SVG paths: 9am (normal) vs 3pm (secret code armed)
  const CLOCK_PATH_9AM = "M18 11.4V18H12.8";
  const CLOCK_PATH_3PM = "M18 11.4V18H23.2";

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
    constructor(storage) {
      this.storage = storage || null;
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

      // Arming states: "idle" | "cleared" | "entering" | "clockPressed"
      this.armingStage = "idle";
      this.secretDigits = "";

      this.forcedRawNumber = this._loadForcedNumber();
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
      } catch (_) {
        // Ignore storage errors in private browsing; in-memory state still works
      }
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
          this.armingStage = "idle";
        } else {
          this.lastOperation = null;
          this.lastOperand = null;
          this.activeOperation = null;
          this.armingStage = "cleared";
          this.secretDigits = "";
        }
      } else {
        this._resetStateToZero();
        this.armingStage = "cleared";
        this.secretDigits = "";
      }
    }

    clock() {
      if (this.armingStage === "entering") {
        this.armingStage = "clockPressed";
      } else if (this.armingStage === "cleared") {
        // Allows canceling an unused armed code via AC -> Clock -> =
        this.armingStage = "clockPressed";
        this.secretDigits = "";
      } else {
        this.armingStage = "idle";
      }
    }

    digit(d) {
      const ch = String(d);
      if (this.isErrorState) {
        this._resetStateToZero();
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
    }

    decimal() {
      if (this.isErrorState) {
        this._resetStateToZero();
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
    }

    toggleSign() {
      if (this.isErrorState) {
        this._resetStateToZero();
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
    }

    operation(op) {
      this.armingStage = "idle";
      if (this.isErrorState) return;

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
      // 1) Check secret arming / disarming sequence: AC -> [digits] -> Clock -> =
      if (this.armingStage === "clockPressed") {
        if (this.secretDigits === "") {
          this._saveForcedNumber(null);
        } else {
          this._saveForcedNumber(sanitizeSecretDigits(this.secretDigits));
        }
        this._resetStateToZero();
        this.armingStage = "idle";
        this.secretDigits = "";
        return;
      }

      this.armingStage = "idle";
      this.secretDigits = "";

      // 2) If armed, output the forced number once, revert to normal calculator, and return clock to 9am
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

      // 3) Standard iOS Calculator evaluation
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
      } else if (this.armingStage === "clockPressed") {
        this.armingStage = "idle";
      }
    }
  }

  // Export for automated testing if run outside browser
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { CalculatorEngine };
  }

  if (typeof document === "undefined") return;

  // --- Browser / iOS Standalone UI Wiring ---
  const engine = new CalculatorEngine(window.localStorage);
  const calculatorEl = document.querySelector(".calculator");
  const displayArea = document.getElementById("displayArea");
  const displayValue = document.getElementById("displayValue");
  const clearLabel = document.getElementById("clearLabel");
  const clearBtn = document.getElementById("clearBtn");
  const clockHands = document.getElementById("clockHands");
  const opButtons = Array.from(document.querySelectorAll('.calc-btn[data-key="op"]'));
  const interactiveButtons = Array.from(document.querySelectorAll(".calc-btn, .top-btn"));

  // Calibrate exact full-screen height to eliminate the iOS WebKit standalone "black chin" bug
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

    const styles = calculatorEl ? window.getComputedStyle(calculatorEl) : null;
    const computedTop = styles ? parseFloat(styles.paddingTop) || 0 : 0;
    const computedBottom = styles ? parseFloat(styles.paddingBottom) || 0 : 0;
    const safeTopPx = Math.max(0, computedTop - 8);

    let h = window.visualViewport ? window.visualViewport.height : window.innerHeight;

    if (isIOSStandalone && isPortraitPhone) {
      const screenH = window.screen.height;
      if (safeTopPx > 0 || screenH - h <= 40) {
        h = Math.max(h, screenH);
      } else if (computedBottom > 10 && screenH - h > 70) {
        const estimatedSafeBottom = computedBottom + 14;
        h = Math.min(screenH, h + estimatedSafeBottom);
      } else {
        h = Math.max(h, document.documentElement.clientHeight);
      }
    }

    document.documentElement.style.setProperty("--app-height", `${Math.round(h)}px`);
  }

  function fitDisplayFont() {
    const text = engine.displayText;
    const len = text.length;
    let scale = 1.12;
    if (len === 7) scale = 0.96;
    else if (len === 8) scale = 0.85;
    else if (len === 9) scale = 0.76;
    else if (len >= 10) scale = Math.max(0.42, 0.76 * (9 / len));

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

    // 3pm when secret code is armed, 9am when normal
    if (clockHands) {
      clockHands.setAttribute("d", engine.isArmed ? CLOCK_PATH_3PM : CLOCK_PATH_9AM);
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
        // Top-right calculator button: purely visual iOS button press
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

  // Instant iOS touch handling with smooth highlight release
  for (const btn of interactiveButtons) {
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
