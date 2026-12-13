import { describe, expect, it } from 'vitest';
import { parsePsLine } from './host.js';

describe('parsePsLine', () => {
  it.each([
    [
      '  501 /usr/bin/node /srv/runner/main.js',
      { pid: 501, command: '/usr/bin/node /srv/runner/main.js' },
    ],
    [
      '12345 xcrun simctl io booted recordVideo /tmp/cm/video.mov',
      { pid: 12345, command: 'xcrun simctl io booted recordVideo /tmp/cm/video.mov' },
    ],
    ['1    /sbin/launchd', { pid: 1, command: '/sbin/launchd' }],
    ['\t77\tmaestro test flujo.yaml', { pid: 77, command: 'maestro test flujo.yaml' }],
    ['42 ', { pid: 42, command: '' }],
  ])('lee %j', (line, expected) => {
    expect(parsePsLine(line)).toEqual(expected);
  });

  it.each([
    [''],
    ['   '],
    ['123'],
    ['abc /bin/sh'],
    ['12a /bin/sh'],
    ['-5 /bin/sh'],
    ['PID COMMAND'],
  ])('descarta %j', (line) => {
    expect(parsePsLine(line)).toBeNull();
  });
});
