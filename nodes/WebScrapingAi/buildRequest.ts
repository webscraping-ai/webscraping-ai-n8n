import { IDataObject, IHttpRequestOptions, INode, NodeOperationError } from 'n8n-workflow';

const BASE_URL = 'https://api.webscraping.ai';

export type GetParam = <T>(name: string, fallback?: T) => unknown;

type QueryParams = IDataObject;

const SCRAPE_OPERATIONS = new Set([
	'aiQuestion',
	'aiFields',
	'html',
	'text',
	'selected',
	'selectedMultiple',
]);

const OPERATION_ENDPOINT: Record<string, string> = {
	aiQuestion: '/ai/question',
	aiFields: '/ai/fields',
	html: '/html',
	text: '/text',
	selected: '/selected',
	selectedMultiple: '/selected-multiple',
	account: '/account',
	serp: '/serp',
	serpLocations: '/serp/locations',
	data: '/data',
};

// Search Options that must be whole numbers of 1 or more. The UI enforces
// minValue 1, but expressions bypass it. Upper bounds are the server's (a free 400).
const SERP_INTEGER_OPTIONS: Record<string, string> = {
	page: 'Page',
	pages: 'Pages',
	radius: 'Radius',
};
const SERP_COORDINATE_OPTIONS: Record<string, string> = { lat: 'Latitude', lon: 'Longitude' };
// The Limit field's default, required by n8n's lint. It means "not set": see below.
const SERP_LOCATIONS_DEFAULT_LIMIT = 50;

// Extra Parameters can't carry these: api_key comes from the credential, and
// url is the operation's own field.
const DATA_RESERVED_PARAMS = new Set(['api_key', 'url']);
// Named fields of the operation: set them there, not as an extra parameter.
const DATA_NAMED_PARAMS = new Set(['country', 'transcript', 'transcript_language']);

/**
 * Pure request shaper for the WebScraping.AI node. Returned options are
 * handed straight to `httpRequestWithAuthentication` — the credential
 * injects `api_key` via generic auth.
 *
 * Throws NodeOperationError on bad user input.
 */
export function buildRequest(
	node: INode,
	operation: string,
	getParam: GetParam,
): IHttpRequestOptions {
	const endpoint = OPERATION_ENDPOINT[operation];
	if (!endpoint) {
		throw new NodeOperationError(node, `Unknown operation: ${operation}`);
	}

	const queryParams: QueryParams = {};

	if (operation === 'aiQuestion') {
		queryParams.url = getParam('url') as string;
		queryParams.question = getParam('question') as string;
		const format = getParam('format', 'json') as string;
		if (format) queryParams.format = format;
	} else if (operation === 'aiFields') {
		queryParams.url = getParam('url') as string;
		queryParams.fields = parseJsonParam(
			node,
			getParam('fields') as string,
			'Fields',
		) as IDataObject;
	} else if (operation === 'html') {
		queryParams.url = getParam('url') as string;
		const format = getParam('format', 'json') as string;
		if (format) queryParams.format = format;
		const returnScriptResult = getParam('return_script_result', false) as boolean;
		if (returnScriptResult) queryParams.return_script_result = returnScriptResult;
	} else if (operation === 'text') {
		queryParams.url = getParam('url') as string;
		const textFormat = getParam('text_format', 'plain') as string;
		if (textFormat) queryParams.text_format = textFormat;
		const returnLinks = getParam('return_links', false) as boolean;
		if (returnLinks) queryParams.return_links = returnLinks;
	} else if (operation === 'selected') {
		queryParams.url = getParam('url') as string;
		const selector = getParam('selector', '') as string;
		if (selector) queryParams.selector = selector;
		const format = getParam('format', 'json') as string;
		if (format) queryParams.format = format;
	} else if (operation === 'selectedMultiple') {
		queryParams.url = getParam('url') as string;
		const parsed = parseJsonParam(node, getParam('selectors') as string, 'Selectors');
		if (!Array.isArray(parsed)) {
			throw new NodeOperationError(node, 'Selectors must be a JSON array');
		}
		queryParams.selectors = parsed as IDataObject[] | string[];
	} else if (operation === 'serp') {
		// Query-shaped, not URL-shaped: none of the scraping additionalOptions apply.
		const q = ((getParam('q', '') as string) ?? '').trim();
		if (!q) {
			throw new NodeOperationError(node, 'Query is required for the Search (SERP) operation');
		}
		queryParams.q = q;
		const serpOptions = (getParam('serpOptions', {}) as Record<string, unknown>) ?? {};
		// Location, lat/lon and uule exclusivity, and radius needing one of them,
		// are checked by the server (a free 400), not here.
		for (const key of [
			'engine',
			'gl',
			'hl',
			'page',
			'pages',
			'location',
			'uule',
			'lat',
			'lon',
			'radius',
		]) {
			const value = serpOptions[key];
			// Only options the user added are present, so an unset Latitude is
			// absent here, never 0 (a valid latitude).
			if (key in SERP_COORDINATE_OPTIONS) {
				if (value === undefined) continue;
				queryParams[key] = formatCoordinate(
					parseCoordinate(node, SERP_COORDINATE_OPTIONS[key], value),
				);
				continue;
			}
			// location/uule go as-is.
			if (value === '' || value === undefined || value === null) continue;
			if (key in SERP_INTEGER_OPTIONS && !(Number.isSafeInteger(value) && (value as number) >= 1)) {
				throw new NodeOperationError(
					node,
					`${SERP_INTEGER_OPTIONS[key]} must be a whole number of 1 or more`,
				);
			}
			queryParams[key] = value as IDataObject[keyof IDataObject];
		}
	} else if (operation === 'serpLocations') {
		// Free lookup of names for Search (SERP)'s Location option.
		const q = getParam('q', '');
		if (typeof q === 'string' && q.trim()) queryParams.q = q.trim();
		const limit = getParam('limit', '');
		if (limit !== '' && limit !== undefined && limit !== null) {
			if (!(Number.isSafeInteger(limit) && (limit as number) >= 1)) {
				throw new NodeOperationError(node, 'Limit must be a whole number of 1 or more');
			}
			// 50 is the untouched default (n8n doesn't tell the two apart) and the API answers
			// it with a 400, so leave it out and let the API use its own default. Any other
			// value is sent as given; the API checks the upper limit.
			if (limit !== SERP_LOCATIONS_DEFAULT_LIMIT) queryParams.limit = limit as number;
		}
	} else if (operation === 'data') {
		// None of the scraping additionalOptions apply. The URL is deliberately not
		// checked client-side: /data accepts any public page, and the server
		// decides what it can parse.
		const rawUrl = getParam('url', '');
		if (rawUrl !== undefined && rawUrl !== null && typeof rawUrl !== 'string') {
			throw new NodeOperationError(node, 'URL must be a string');
		}
		// Trimmed like serp's q (deliberate); otherwise sent byte for byte.
		const url = (rawUrl ?? '').trim();
		if (!url) {
			throw new NodeOperationError(node, 'URL is required for the Get Structured Data operation');
		}
		const extra = (getParam('extraParams', {}) as { parameter?: unknown } | null) ?? {};
		const pairs = Array.isArray(extra.parameter) ? extra.parameter : [];
		for (const pair of pairs as Array<{ name?: unknown; value?: unknown }>) {
			const name = typeof pair?.name === 'string' ? pair.name.trim() : '';
			if (!name) continue;
			if (DATA_RESERVED_PARAMS.has(name)) {
				throw new NodeOperationError(node, `Extra Parameters must not contain "${name}"`);
			}
			if (DATA_NAMED_PARAMS.has(name)) {
				throw new NodeOperationError(
					node,
					`Extra Parameters must not contain "${name}": use the ${name} field instead`,
				);
			}
			if (Object.prototype.hasOwnProperty.call(queryParams, name)) {
				throw new NodeOperationError(node, `Extra Parameters contain "${name}" more than once`);
			}
			const value = pair.value;
			if (value === undefined || value === null) continue;
			if (typeof value === 'object') {
				throw new NodeOperationError(
					node,
					`Extra parameter "${name}" must be a string, number or boolean`,
				);
			}
			queryParams[name] = value as string | number | boolean;
		}
		queryParams.url = url;
		const country = getParam('country', '');
		if (typeof country === 'string' && country.trim()) queryParams.country = country.trim();
		const transcript = getParam('transcript', false);
		if (transcript === true) queryParams.transcript = true;
		const transcriptLanguage = getParam('transcript_language', '');
		if (typeof transcriptLanguage === 'string' && transcriptLanguage.trim()) {
			queryParams.transcript_language = transcriptLanguage.trim();
		}
	}

	if (SCRAPE_OPERATIONS.has(operation)) {
		const additionalOptions = (getParam('additionalOptions', {}) as Record<string, unknown>) ?? {};
		for (const [key, value] of Object.entries(additionalOptions)) {
			if (value === '' || value === undefined || value === null) continue;
			if (key === 'headers' && typeof value === 'string') {
				queryParams[key] = parseJsonParam(node, value, 'Headers') as IDataObject;
			} else {
				queryParams[key] = value as IDataObject[keyof IDataObject];
			}
		}
	}

	// Server-side analytics signal — mirrors MCP's `from_mcp_server`.
	// Lets us measure what share of API traffic originates from n8n workflows.
	queryParams.from_n8n = true;

	return {
		url: `${BASE_URL}${endpoint}`,
		method: 'GET',
		qs: queryParams,
		// The API reads repeated keys (selectors=h1&selectors=p). n8n's default
		// `indices` (selectors[0]=h1) is silently ignored and /selected-multiple
		// returns [[]]. Objects (headers, fields) still encode as headers[Cookie]=.
		arrayFormat: 'repeat',
		returnFullResponse: true,
		json: false,
	};
}

const COORDINATE_STRING = /^\s*[+-]?(\d+\.?\d*|\.\d+)\s*$/;

/**
 * Latitude/Longitude: a finite number, or a decimal string from an expression
 * (Sheets, CSV). No validateType here: n8n would turn a blank cell ('') into 0,
 * a valid coordinate, and silently search (and bill) the wrong place. So a
 * blank, null or anything else that isn't a plain decimal is an error.
 */
function parseCoordinate(node: INode, label: string, value: unknown): number {
	let n = NaN;
	if (typeof value === 'number') n = value;
	else if (typeof value === 'string' && COORDINATE_STRING.test(value)) n = Number(value);
	if (!Number.isFinite(n)) {
		throw new NodeOperationError(
			node,
			`${label} must be a number (leave the option out when there is no value)`,
		);
	}
	return n;
}

/**
 * Plain decimal for lat/lon: the API accepts only `-?digits[.digits]`, and
 * String(1e-7) is "1e-7". At most 7 fraction digits (about 1 cm), trailing
 * zeros and a trailing "." trimmed: 30.2672 -> "30.2672", 1e-7 -> "0.0000001",
 * 1e-9 -> "0", 48 -> "48", -0 -> "0".
 */
export function formatCoordinate(value: number): string {
	// toFixed falls back to exponent notation from 1e21; far outside any
	// valid coordinate, so the server's range check still answers it.
	const fixed = Math.abs(value) < 1e21 ? value.toFixed(7) : BigInt(Math.trunc(value)).toString();
	const trimmed = fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
	return trimmed === '-0' ? '0' : trimmed;
}

function parseJsonParam(node: INode, raw: string, label: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		throw new NodeOperationError(node, `Invalid JSON in ${label} parameter`);
	}
}
