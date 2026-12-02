/**
 * The ES2023 array methods Hermes may lack: `toSorted`, `toReversed`, `toSpliced`, `with`,
 * `findLast` and `findLastIndex`. A unit test on Node has them, so a missing one would only throw
 * on the device (`undefined is not a function`).
 *
 * Each is installed only when absent, so a Hermes that ships one keeps its own. They are not
 * enumerable, like the built-ins, and work on array-likes through `this`.
 */
(function () {
  var proto = Array.prototype;

  function define(name, fn) {
    if (typeof proto[name] === 'function') return;
    Object.defineProperty(proto, name, {
      value: fn,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }

  function toLength(object) {
    var length = Math.floor(Number(object.length)) || 0;
    return length < 0 ? 0 : Math.min(length, Number.MAX_SAFE_INTEGER);
  }

  function relative(index, length) {
    var n = Math.trunc(Number(index)) || 0;
    return n < 0 ? Math.max(length + n, 0) : Math.min(n, length);
  }

  function copy(object) {
    var length = toLength(object);
    var result = new Array(length);
    for (var i = 0; i < length; i++) result[i] = object[i];
    return result;
  }

  define('toReversed', function toReversed() {
    return copy(Object(this)).reverse();
  });

  define('toSorted', function toSorted(compare) {
    if (compare !== undefined && typeof compare !== 'function') {
      throw new TypeError('The comparison function must be either a function or undefined');
    }
    return copy(Object(this)).sort(compare);
  });

  define('toSpliced', function toSpliced(start, deleteCount) {
    var object = Object(this);
    var length = toLength(object);
    var from = relative(start, length);
    var skip =
      arguments.length === 0
        ? 0
        : arguments.length === 1
          ? length - from
          : Math.min(Math.max(Math.trunc(Number(deleteCount)) || 0, 0), length - from);
    var items = Array.prototype.slice.call(arguments, 2);
    var result = copy(object);
    result.splice.apply(result, [from, skip].concat(items));
    return result;
  });

  define('with', function withIndex(index, value) {
    var object = Object(this);
    var length = toLength(object);
    var n = Math.trunc(Number(index)) || 0;
    var at = n < 0 ? length + n : n;
    if (at < 0 || at >= length) throw new RangeError('Invalid index : ' + index);
    var result = copy(object);
    result[at] = value;
    return result;
  });

  define('findLast', function findLast(predicate, thisArg) {
    var object = Object(this);
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    for (var i = toLength(object) - 1; i >= 0; i--) {
      if (predicate.call(thisArg, object[i], i, object)) return object[i];
    }
    return undefined;
  });

  define('findLastIndex', function findLastIndex(predicate, thisArg) {
    var object = Object(this);
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    for (var i = toLength(object) - 1; i >= 0; i--) {
      if (predicate.call(thisArg, object[i], i, object)) return i;
    }
    return -1;
  });
})();
