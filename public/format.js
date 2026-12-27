(function (global) {
  "use strict";

  const MINUS = "\u2212";
  const formatters = new Map();

  function isNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function formatter(min, max) {
    const key = String(min) + ":" + String(max);
    if (!formatters.has(key)) {
      formatters.set(
        key,
        new Intl.NumberFormat("en-US", {
          minimumFractionDigits: min,
          maximumFractionDigits: max,
        }),
      );
    }
    return formatters.get(key);
  }

  function fixed(value, digits) {
    if (!isNumber(value)) return "—";
    return formatter(digits, digits).format(value);
  }

  function integer(value) {
    if (!isNumber(value)) return "—";
    return formatter(0, 0).format(value);
  }

  function withSign(value, formatAbsolute) {
    if (!isNumber(value)) return "—";
    const sign = value < 0 ? MINUS : "";
    return sign + formatAbsolute(Math.abs(value));
  }

  function compactAbsolute(value) {
    if (value >= 999.995e9) return fixed(value / 1e12, 2) + "T";
    if (value >= 999.995e6) return fixed(value / 1e9, 2) + "B";
    if (value >= 999.995e3) return fixed(value / 1e6, 2) + "M";
    if (value >= 999.995) return fixed(value / 1e3, 2) + "K";
    return integer(value);
  }

  function compactNumber(value) {
    if (!isNumber(value)) return "—";
    if (value === 0) return "0";
    return withSign(value, compactAbsolute);
  }

  function usdFixed(value, digits) {
    return withSign(value, (absolute) => "$" + fixed(absolute, digits));
  }

  function priceDecimals(absolute) {
    if (absolute >= 1) return 2;
    if (absolute >= 0.01) return 4;
    if (absolute >= 0.0001) return 6;
    return 8;
  }

  function price(value) {
    if (!isNumber(value)) return "—";
    return withSign(
      value,
      (absolute) => "$" + fixed(absolute, priceDecimals(absolute)),
    );
  }

  function priceAxis(value) {
    if (!isNumber(value)) return "—";
    return withSign(value, (absolute) => {
      if (absolute >= 1e6) return "$" + compactAbsolute(absolute);
      if (absolute >= 1000) return "$" + formatter(0, 0).format(absolute);
      if (absolute >= 1) return "$" + fixed(absolute, 2);
      if (absolute >= 0.01) return "$" + fixed(absolute, 4);
      if (absolute >= 0.0001) return "$" + fixed(absolute, 6);
      return "$" + fixed(absolute, 8);
    });
  }

  function usd(value) {
    return usdFixed(value, 2);
  }

  function usdCompact(value) {
    if (!isNumber(value)) return "—";
    return withSign(value, (absolute) => {
      if (absolute >= 999.995) return "$" + compactAbsolute(absolute);
      return "$" + fixed(absolute, 2);
    });
  }

  function usdReference(value) {
    return usdFixed(value, 4);
  }

  function decimal(value, digits) {
    return fixed(value, digits === undefined ? 2 : digits);
  }

  function percent(value, digits) {
    if (!isNumber(value)) return "—";
    const places = digits === undefined ? 2 : digits;
    return withSign(value, (absolute) => fixed(absolute, places) + "%");
  }

  function signedPercent(value, digits) {
    if (!isNumber(value)) return "—";
    const places = digits === undefined ? 2 : digits;
    const threshold = 0.5 * 10 ** -places;
    if (Math.abs(value) < threshold) return fixed(0, places) + "%";
    const sign = value > 0 ? "+" : MINUS;
    return sign + fixed(Math.abs(value), places) + "%";
  }

  function duration(value) {
    if (!isNumber(value)) return "—";
    if (Math.abs(value) >= 1000) {
      return withSign(value, (absolute) => fixed(absolute / 1000, 2) + " s");
    }
    return withSign(value, (absolute) => fixed(absolute, 0) + " ms");
  }

  function daiAmount(value) {
    if (!isNumber(value)) return "—";
    if (value === 0) return usdFixed(0, 2);
    const absolute = Math.abs(value);
    const digits = absolute >= 0.01 ? 2 : absolute >= 0.0001 ? 6 : 8;
    return usdFixed(value, digits);
  }

  global.AnubisFormat = Object.freeze({
    MINUS,
    formatPrice: price,
    formatPriceAxis: priceAxis,
    formatUsd: usd,
    formatUsdCompact: usdCompact,
    formatUsdReference: usdReference,
    formatCompactNumber: compactNumber,
    formatInteger: integer,
    formatDecimal: decimal,
    formatPercent: percent,
    formatSignedPercent: signedPercent,
    formatDuration: duration,
    formatDaiAmount: daiAmount,
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
