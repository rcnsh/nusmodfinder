// @ts-check
import { describe, expect, it } from 'vitest';
import { semesterMonths } from '../../public/year.js';

describe('semesterMonths', () => {
  it('names Sem 1 in the first year, Sem 2 in the second, and both across them', () => {
    expect(semesterMonths('2030-2031')).toEqual({ 1: 'Aug–Dec 2030', 2: 'Jan–May 2031', both: 'Aug 2030–May 2031' });
  });
});
