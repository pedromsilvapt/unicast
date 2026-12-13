import * as franc from 'franc';
import * as path from 'path';
import { Config } from '../Config';

/**
 * ISO 639-3 codes franc can detect: the trigram languages in `data.json` (grouped by script),
 * plus the languages detected by their script alone in `expressions.js` (`jpn`, `kor`, `tha`, ...),
 * whose keys are mixed with script names (`Latin`, `Cyrillic`, ...)
 */
const FRANC_LANGUAGES : Set<string> = new Set( [
    ...Object.values( require( 'franc/data.json' ) as Record<string, Record<string, string>> )
        .flatMap( languages => Object.keys( languages ) ),
    ...Object.keys( require( 'franc/expressions.js' ) )
        .filter( key => /^[a-z]{3}$/.test( key ) )
] );

/**
 * ISO codes franc does not know, but that are common enough to be found in subtitle file names.
 * Derived from the SIL ISO 639-3 code table (https://iso639-3.sil.org/code_tables/download_tables)
 */
const ISO_LANGUAGES_MISSING_FROM_FRANC : string[] = [
    // ISO 639-3 codes of languages with an ISO 639-1 (two letter) code. Some franc can't detect at all
    // (`isl`, `lat`), others it detects as a specific language of the macrolanguage (`ara` as `arb`, `zho` as `cmn`)
    'aar', 'abk', 'ara', 'arg', 'asm', 'ava', 'ave', 'aym', 'aze', 'bak', 'bis', 'bre', 'cha', 'che', 'chu',
    'chv', 'cor', 'cos', 'cre', 'cym', 'div', 'dzo', 'eus', 'fao', 'fij', 'fry', 'ful', 'gla', 'gle', 'glv',
    'grn', 'hbs', 'her', 'hmo', 'ido', 'iku', 'ile', 'ina', 'ipk', 'isl', 'kal', 'kas', 'kau', 'kik', 'kom',
    'kon', 'kua', 'kur', 'lat', 'lim', 'ltz', 'lub', 'mah', 'mlg', 'mlt', 'mon', 'mri', 'msa', 'nau', 'nav',
    'nbl', 'nde', 'nor', 'oci', 'oji', 'orm', 'oss', 'pli', 'pus', 'que', 'roh', 'san', 'sme', 'smo', 'snd',
    'sqi', 'srd', 'swa', 'tah', 'ton', 'twi', 'uzb', 'vol', 'wln', 'yid', 'zha', 'zho',
    // ISO 639-2/B (bibliographic) codes that differ from their ISO 639-3 code (`ger` for `deu`, `fre` for `fra`)
    'tib', 'cze', 'wel', 'ger', 'gre', 'baq', 'per', 'fre', 'arm', 'ice', 'geo', 'mac', 'mao', 'may', 'bur',
    'dut', 'rum', 'slo', 'alb', 'chi',
];

const KNOWN_LANGUAGES : Set<string> = new Set( [ ...FRANC_LANGUAGES, ...ISO_LANGUAGES_MISSING_FROM_FRANC ] );

/**
 * Lowercase ISO 639-3 codes, optionally followed by a region/script (`por`, `por-BR`).
 * The main code must be lowercase, so release tags (`HDR`, `DTS`) and capitalized title words
 * that happen to be language codes (`Sun`, `Men`) are not mistaken for languages
 */
const FILENAME_LANGUAGE = /^([a-z]{3})(-[A-Za-z]{2,4})?$/;

/**
 * Counter appended to a subtitle file name when another with the same name already exists (`Movie.eng-1.srt`)
 */
const FILENAME_COUNTER = /-\d+$/;

/**
 * Detects the language of the given text, returning its ISO 639-3 code (`eng`, `por`, ...),
 * or null if it could not be determined
 */
export function detectLanguage ( text : string ) : string | null {
    const language = franc( text );

    return language && language !== 'und' ? language : null;
}

/**
 * Returns the language declared in a subtitle file name (`Movie.eng.forced.srt` -> `eng`), if any.
 * A trailing counter is ignored (`Movie.eng-1.srt` -> `eng`).
 * Only known ISO codes and the given extra languages (matched case-insensitively, in any format, like `pob` or
 * `pt-BR`) are accepted, so other segments (`forced`, `sdh`, `1080p`, ...) are skipped
 */
export function getFilenameLanguage ( filename : string, extraLanguages : Iterable<string> = [] ) : string | null {
    if ( !filename ) {
        return null;
    }

    const extras = new Set( Array.from( extraLanguages, language => language.toLowerCase() ) );

    const segments = path.basename( filename, path.extname( filename ) ).split( '.' );

    for ( let segment of segments ) {
        segment = segment.replace( FILENAME_COUNTER, '' );

        if ( extras.has( segment.toLowerCase() ) ) {
            return segment;
        }

        const match = FILENAME_LANGUAGE.exec( segment );

        if ( match && KNOWN_LANGUAGES.has( match[ 1 ] ) ) {
            return segment;
        }
    }

    return null;
}

/**
 * Adds the language to a subtitle file name (`Movie.srt` -> `Movie.por.srt`),
 * unless the file name already declares one (see `getFilenameLanguage`)
 */
export function setFilenameLanguage ( filename : string, language : string, extraLanguages : Iterable<string> = [] ) : string {
    if ( !filename || !language || getFilenameLanguage( filename, extraLanguages ) ) {
        return filename;
    }

    const ext = path.extname( filename );

    return filename.slice( 0, filename.length - ext.length ) + '.' + language + ext;
}

/**
 * Languages configured by the user (`primaryLanguage` followed by `secondaryLanguages`)
 */
export function getConfiguredLanguages ( config : Config ) : string[] {
    const primary = config.get<string>( 'primaryLanguage', null );

    const secondary = config.get<string[]>( 'secondaryLanguages', [] ) || [];

    return [ primary, ...secondary ].filter( language => typeof language === 'string' && language !== '' );
}
