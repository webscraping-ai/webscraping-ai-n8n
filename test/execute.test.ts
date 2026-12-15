import { IExecuteFunctions, INode } from 'n8n-workflow';

import { WebScrapingAi } from '../nodes/WebScrapingAi/WebScrapingAi.node';

const node = {
	id: 'test',
	name: 'WebScraping.AI',
	type: 'webScrapingAi',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
} as INode;

const FAKE_KEY_IN_URL = 'leak-probe-123';

/** Minimal IExecuteFunctions for one input item and the `data` operation. */
function context(
	params: Record<string, unknown>,
	httpRequest: jest.Mock,
	continueOnFail = true,
): IExecuteFunctions {
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name in params ? params[name] : fallback,
		getNode: () => node,
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: httpRequest,
			returnJsonArray: (items: unknown) => items,
		},
	} as unknown as IExecuteFunctions;
}

const jsonResponse = (body: unknown) => ({
	headers: { 'content-type': 'application/json; charset=utf-8' },
	body: JSON.stringify(body),
});

describe('execute: data', () => {
	test('passes unknown provider/type strings and a null data through unchanged', async () => {
		const body = {
			request_parameters: {
				url: 'https://future.example/page',
				provider: 'some_future_site',
				type: 'some_future_type',
			},
			parse_status: 'parse_failed',
			data: null,
		};
		const http = jest.fn().mockResolvedValue(jsonResponse(body));
		const [items] = await new WebScrapingAi().execute.call(
			context({ operation: 'data', url: 'https://future.example/page' }, http),
		);

		expect(items).toEqual([{ json: body, pairedItem: { item: 0 } }]);
		expect(http).toHaveBeenCalledTimes(1);
		expect(http.mock.calls[0][1].url).toBe('https://api.webscraping.ai/data');
	});

	test('surfaces the server 400 {message} (continueOnFail) without the API key', async () => {
		const message =
			'Unsupported URL for /data. Supported sites: youtube, tiktok, twitter, linkedin, instagram, reddit. For other sites, use /ai/fields for AI-powered extraction.';
		const error = Object.assign(
			new Error(
				`Request failed with status code 400 (https://api.webscraping.ai/data?api_key=${FAKE_KEY_IN_URL})`,
			),
			{ response: { status: 400, body: JSON.stringify({ message }) } },
		);
		const http = jest.fn().mockRejectedValue(error);
		const [items] = await new WebScrapingAi().execute.call(
			context({ operation: 'data', url: 'https://example.com/' }, http),
		);

		expect(items).toEqual([{ json: { error: message }, pairedItem: { item: 0 } }]);
		expect(JSON.stringify(items)).not.toContain(FAKE_KEY_IN_URL);
	});

	test('surfaces an /ai/* error that carries only a legacy error field (continueOnFail)', async () => {
		const reason = 'Invalid page or question: the page does not mention delivery times';
		const error = Object.assign(new Error('Request failed with status code 400'), {
			response: { status: 400, body: JSON.stringify({ error: reason }) },
		});
		const http = jest.fn().mockRejectedValue(error);
		const [items] = await new WebScrapingAi().execute.call(
			context(
				{ operation: 'aiQuestion', url: 'https://example.com/', question: 'Delivery time?' },
				http,
			),
		);

		expect(items).toEqual([{ json: { error: reason }, pairedItem: { item: 0 } }]);
	});

	test('redacts the API key from a transport error that quotes the request URL', async () => {
		const error = new Error(
			`getaddrinfo ENOTFOUND api.webscraping.ai (https://api.webscraping.ai/data?url=https%3A%2F%2Fexample.com%2F&from_n8n=true&api_key=${FAKE_KEY_IN_URL})`,
		);
		const http = jest.fn().mockRejectedValue(error);
		const [items] = await new WebScrapingAi().execute.call(
			context({ operation: 'data', url: 'https://example.com/' }, http),
		);

		expect(JSON.stringify(items)).not.toContain(FAKE_KEY_IN_URL);
		expect(JSON.stringify(items)).toContain('api_key=[REDACTED]');
	});

	test('a blank URL fails before any request', async () => {
		const http = jest.fn();
		await expect(
			new WebScrapingAi().execute.call(context({ operation: 'data', url: '  ' }, http, false)),
		).rejects.toThrow(/URL is required/);
		expect(http).not.toHaveBeenCalled();
	});
});

describe('execute: serpLocations', () => {
	test('returns one item per location', async () => {
		const austin = {
			id: '1026201',
			google_id: 1026201,
			google_parent_id: 21176,
			name: 'Austin',
			canonical_name: 'Austin,Texas,United States',
			country_code: 'US',
			target_type: 'City',
			reach: 974447,
			gps: [-97.7431, 30.2672],
		};
		const country = {
			id: '2840',
			google_id: 2840,
			google_parent_id: null,
			name: 'United States',
			canonical_name: 'United States',
			country_code: 'US',
			target_type: 'Country',
			reach: 300000000,
			gps: [-77.0369, 38.9072],
		};
		const http = jest.fn().mockResolvedValue(jsonResponse([austin, country]));
		const [items] = await new WebScrapingAi().execute.call(
			context({ operation: 'serpLocations', q: 'austin', limit: 2 }, http),
		);

		expect(items).toEqual([
			{ json: austin, pairedItem: { item: 0 } },
			{ json: country, pairedItem: { item: 0 } },
		]);
		expect(http.mock.calls[0][1].url).toBe('https://api.webscraping.ai/serp/locations');
		expect(http.mock.calls[0][1].qs).toEqual({ q: 'austin', limit: 2, from_n8n: true });
	});

	test('no matches gives no items', async () => {
		const http = jest.fn().mockResolvedValue(jsonResponse([]));
		const [items] = await new WebScrapingAi().execute.call(
			context({ operation: 'serpLocations', q: 'zzzz' }, http),
		);
		expect(items).toEqual([]);
	});
});
