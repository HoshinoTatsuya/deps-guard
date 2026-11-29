import { valueText } from './value-text';

describe('valueText: the text of a thrown value does not throw', () => {
  it('a value without a prototype gives the object tag', () => {
    expect(valueText(Object.create(null))).toBe('[object Object]');
  });

  it('a throwing toString gives message if it is a string', () => {
    const value = {
      message: 'the original reason',
      toString: () => {
        throw new Error('toString');
      },
    };
    expect(valueText(value)).toBe('the original reason');
  });

  it('a throwing Symbol.toPrimitive gives the object tag', () => {
    const value = {
      [Symbol.toPrimitive]: () => {
        throw new Error('toPrimitive');
      },
    };
    expect(valueText(value)).toBe('[object Object]');
  });

  it('a throwing message getter together with a throwing toString gives the fallback text', () => {
    const value = Object.create(null, {
      message: {
        get: () => {
          throw new Error('message');
        },
      },
    });
    expect(valueText(value)).toBe('[value without text]');
  });

  it('an ordinary error gives "Name: message"', () => {
    expect(valueText(new TypeError('bad argument'))).toBe('TypeError: bad argument');
  });

  it('a string and undefined as String()', () => {
    expect(valueText('text')).toBe('text');
    expect(valueText(undefined)).toBe('undefined');
  });
});
