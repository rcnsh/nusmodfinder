// @ts-check
import file from 'cards-data';
import { parseCardsFile } from './card-file.js';

/** @type {ReturnType<typeof parseCardsFile> | null} */
let parsed = null;

export const cards = () => (parsed ??= parseCardsFile(file));
