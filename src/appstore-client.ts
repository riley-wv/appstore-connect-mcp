/**
 * App Store Connect API Client
 * Real implementation using Apple's App Store Connect API
 */

import { gunzipSync } from 'node:zlib';
import jwt from 'jsonwebtoken';
import { joinSegments, summariseSales, type SalesSummary } from './reports.js';

export interface AppStoreConfig {
  keyId: string;
  issuerId: string;
  privateKey: string;
  bundleId: string;
  appStoreId?: string;
  /** Identifies the account in sales and finance reports. */
  vendorNumber?: string;
}

export interface AppInfo {
  id: string;
  name: string;
  bundleId: string;
  sku: string;
  primaryLocale: string;
  contentRightsDeclaration?: string;
}

export interface AppStoreVersion {
  id: string;
  versionString: string;
  platform: string;
  state: string;
  releaseType?: string;
  earliestReleaseDate?: string;
  copyright?: string;
  createdDate: string;
}

export interface AppPrice {
  territory: string;
  currency?: string;
  customerPrice?: string;
  proceeds?: string;
  startDate?: string;
  endDate?: string;
  /** Whether it was set for this territory, rather than worked out from the base territory. */
  manual: boolean;
}

/** An ID as part of a path. `..` would otherwise lead to another endpoint. */
export function pathId(id: string): string {
  if (/^\.{0,2}$/.test(id)) throw new Error(`"${id}" is not an ID`);
  return encodeURIComponent(id);
}

function toApp(app: any): AppInfo {
  const { name, bundleId, sku, primaryLocale, contentRightsDeclaration } = app.attributes;
  return { id: app.id, name, bundleId, sku, primaryLocale, contentRightsDeclaration };
}

function toVersion(version: any): AppStoreVersion {
  const { versionString, platform, appVersionState, releaseType, earliestReleaseDate, copyright, createdDate } =
    version.attributes;
  return {
    id: version.id,
    versionString,
    platform,
    state: appVersionState,
    releaseType,
    earliestReleaseDate,
    copyright,
    createdDate,
  };
}

/** The included resource that a relationship points to. */
function related(answer: any, resource: any, relationship: string): any {
  const link = resource.relationships?.[relationship]?.data;
  return link && answer.included?.find((other: any) => other.type === link.type && other.id === link.id);
}

const CATEGORIES = [
  'primaryCategory',
  'primarySubcategoryOne',
  'primarySubcategoryTwo',
  'secondaryCategory',
  'secondarySubcategoryOne',
  'secondarySubcategoryTwo',
] as const;

/** An error answer from Apple, with the HTTP status for callers that handle some of them. */
export class AppStoreApiError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`App Store API error: ${status} - ${detail}`);
    this.name = 'AppStoreApiError';
  }
}

/**
 * Every reason in an error answer. When Apple refuses a review submission, the reasons that
 * matter (such as a missing screenshot) are in `meta.associatedErrors`, keyed by resource.
 */
function describeApiErrors(text: string): string {
  let errors: any;
  try {
    errors = JSON.parse(text).errors;
  } catch {
    return text;
  }
  if (!Array.isArray(errors) || errors.length === 0) return text;

  const describe = (error: any) =>
    `${error.detail || error.title || 'Unknown error'}${error.code ? ` [${error.code}]` : ''}`;
  return errors
    .flatMap((error: any) => [
      describe(error),
      ...Object.entries(error.meta?.associatedErrors ?? {}).flatMap(([resource, associated]) =>
        (Array.isArray(associated) ? associated : []).map((item) => `${resource}: ${describe(item)}`)
      ),
    ])
    .join('; ');
}

/** The text of an answer, unzipped if it is a gzip file. */
async function readText(response: Response): Promise<string> {
  const bytes = Buffer.from(await response.arrayBuffer());
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return (zipped ? gunzipSync(bytes) : bytes).toString('utf8');
}

export class AppStoreConnectClient {
  private config: AppStoreConfig;
  private baseUrl = 'https://api.appstoreconnect.apple.com';

  constructor(config: AppStoreConfig) {
    // Check if private key is base64 encoded and trim whitespace
    let privateKey = config.privateKey.trim();
    if (!privateKey.includes('BEGIN PRIVATE KEY')) {
      // Try to decode from base64
      try {
        const decoded = Buffer.from(privateKey, 'base64').toString('utf-8').trim();
        if (decoded.includes('BEGIN PRIVATE KEY')) {
          privateKey = decoded;
        }
      } catch (e) {
        // Not base64, use as is
      }
    }
    
    this.config = {
      ...config,
      privateKey
    };
  }

  /**
   * Generate JWT token for App Store Connect API authentication
   */
  private generateToken(): string {
    try {
      const payload = {
        iss: this.config.issuerId,
        exp: Math.floor(Date.now() / 1000) + (20 * 60), // 20 minutes
        aud: 'appstoreconnect-v1'
      };

      console.log('Generating JWT with issuer:', this.config.issuerId);
      console.log('Key ID:', this.config.keyId);
      
      const token = jwt.sign(payload, this.config.privateKey, {
        algorithm: 'ES256',
        header: {
          alg: 'ES256',
          kid: this.config.keyId,  // ✅ CORRECT: 'kid' in header
          typ: 'JWT'
        }
      });
      
      console.log('JWT generated successfully');
      return token;
    } catch (error: any) {
      console.error('Failed to generate JWT:', error.message);
      throw new Error(`JWT generation failed: ${error.message}`);
    }
  }

  /**
   * Make authenticated request to App Store Connect API. Resolves to the text of the answer,
   * which is empty when Apple sends no content. Reports come gzipped, and are unzipped here.
   */
  async requestText(endpoint: string, options: {
    method?: string;
    body?: any;
    accept?: string;
  } = {}): Promise<string> {
    const { method = 'GET', body, accept = 'application/json' } = options;
    const token = this.generateToken();

    // Without the query, which can hold a tester's email address.
    console.log(`Making ${method} request to: ${endpoint.split('?')[0]}`);

    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': accept,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await readText(response);

    if (!response.ok) {
      console.error(`API Error Response (${response.status}):`, text);
      throw new AppStoreApiError(response.status, describeApiErrors(text) || response.statusText);
    }

    return text;
  }

  /**
   * Make a request that Apple answers with JSON. Resolves to null when Apple answers with no
   * body, as it does (204) for deletes and relationship changes.
   */
  async makeRequest(endpoint: string, options?: {
    method?: string;
    body?: any;
  }): Promise<any> {
    const text = await this.requestText(endpoint, options);
    return text ? JSON.parse(text) : null;
  }

  /**
   * Get a list, following Apple's links to the next page until the last one or `maxPages`. The
   * answer's `links.next` is there only if pages are left.
   */
  async makePagedRequest(endpoint: string, maxPages = Infinity): Promise<any> {
    const answer = await this.makeRequest(endpoint);
    if (!Array.isArray(answer?.data)) return answer;

    const data = [...answer.data];
    const included = [...(answer.included ?? [])];
    let next = answer.links?.next;
    for (let page = 1; next && page < maxPages; page++) {
      const url = new URL(next, this.baseUrl);
      if (url.origin !== this.baseUrl) throw new Error(`Apple's next page is on another host, ${url.origin}`);
      const more = await this.makeRequest(`${url.pathname}${url.search}`);
      data.push(...more.data);
      included.push(...(more.included ?? []));
      next = more.links?.next;
    }
    return { ...answer, data, included, links: { ...answer.links, next } };
  }

  /**
   * List all apps in App Store Connect
   */
  async listApps(): Promise<AppInfo[]> {
    try {
      const data = await this.makePagedRequest('/v1/apps?limit=200');
      return data.data.map(toApp);
    } catch (error: any) {
      console.error('Error listing apps:', error);
      throw new Error(`Failed to fetch apps from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * Get detailed information about a specific app
   */
  async getAppInfo(appId: string): Promise<AppInfo | null> {
    try {
      const data = await this.makeRequest(`/v1/apps/${pathId(appId)}`);
      return data?.data ? toApp(data.data) : null;
    } catch (error: any) {
      console.error('Error getting app info:', error);
      throw new Error(`Failed to fetch app info from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * Get the totals of a Sales Summary report. Without a date, Apple gives the newest daily report.
   */
  async getSalesData(params: { date?: string; frequency?: string; vendorNumber?: string } = {}): Promise<SalesSummary> {
    const { date, frequency = 'DAILY', vendorNumber = this.config.vendorNumber } = params;
    if (!vendorNumber) {
      throw new Error(
        'Sales reports need your vendor number. Pass vendorNumber, or set APPLE_VENDOR_NUMBER. It is at the top of Payments and Financial Reports in App Store Connect.'
      );
    }
    if (!date && frequency !== 'DAILY') throw new Error(`A ${frequency} report needs a date`);

    try {
      const query = new URLSearchParams({
        'filter[vendorNumber]': vendorNumber,
        'filter[reportType]': 'SALES',
        'filter[reportSubType]': 'SUMMARY',
        'filter[frequency]': frequency,
      });
      if (date) query.set('filter[reportDate]', date);
      return summariseSales(await this.requestText(`/v1/salesReports?${query}`, { accept: 'application/a-gzip' }));
    } catch (error: any) {
      console.error('Error getting sales data:', error);
      throw new Error(`Failed to fetch sales data from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * List the analytics reports that Apple generates for an app, by the request that asked for them
   */
  async listAnalyticsReports(appId: string): Promise<any[]> {
    try {
      const requests = await this.makePagedRequest(`/v1/apps/${pathId(appId)}/analyticsReportRequests?limit=200`);
      return await Promise.all(
        requests.data.map(async (request: any) => {
          const reports = await this.makePagedRequest(`/v1/analyticsReportRequests/${pathId(request.id)}/reports?limit=200`);
          return {
            id: request.id,
            accessType: request.attributes.accessType,
            stoppedDueToInactivity: request.attributes.stoppedDueToInactivity,
            reports: reports.data.map((report: any) => ({ id: report.id, ...report.attributes })),
          };
        })
      );
    } catch (error: any) {
      console.error('Error getting analytics:', error);
      throw new Error(`Failed to fetch analytics from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * Download the newest instance of an analytics report, or the one for `processingDate`.
   * Resolves to null if Apple hasn't generated one.
   */
  async getAnalyticsReport(params: {
    reportId: string;
    granularity?: string;
    processingDate?: string;
  }): Promise<{ granularity: string; processingDate: string; text: string } | null> {
    try {
      const query = new URLSearchParams({ limit: '200' });
      if (params.granularity) query.set('filter[granularity]', params.granularity);
      if (params.processingDate) query.set('filter[processingDate]', params.processingDate);
      const instances = await this.makePagedRequest(`/v1/analyticsReports/${pathId(params.reportId)}/instances?${query}`);
      const [newest] = instances.data.sort((a: any, b: any) =>
        b.attributes.processingDate.localeCompare(a.attributes.processingDate)
      );
      if (!newest) return null;

      const segments = await this.makePagedRequest(`/v1/analyticsReportInstances/${pathId(newest.id)}/segments?limit=200`);
      const texts: string[] = [];
      for (const segment of segments.data) {
        // The URL is already signed, so it doesn't get our token.
        const response = await fetch(segment.attributes.url);
        if (!response.ok) throw new Error(`Downloading the report failed with status ${response.status}`);
        texts.push(await readText(response));
      }
      return {
        granularity: newest.attributes.granularity,
        processingDate: newest.attributes.processingDate,
        text: joinSegments(texts),
      };
    } catch (error: any) {
      console.error('Error getting analytics report:', error);
      throw new Error(`Failed to download the analytics report: ${error.message}`);
    }
  }

  /**
   * Get the app's 50 newest builds, newest first
   */
  async getBuilds(appId: string): Promise<any[]> {
    try {
      // Not /v1/apps/{id}/builds, which can neither sort nor include the app version.
      const query = new URLSearchParams({
        'filter[app]': appId,
        include: 'preReleaseVersion',
        sort: '-uploadedDate',
        limit: '50',
      });
      const data = await this.makeRequest(`/v1/builds?${query}`);
      
      return data.data?.map((build: any) => {
        const appVersion = data.included?.find(
          (resource: any) =>
            resource.type === 'preReleaseVersions' &&
            resource.id === build.relationships?.preReleaseVersion?.data?.id
        );
        return {
          id: build.id,
          version: appVersion?.attributes.version,
          platform: appVersion?.attributes.platform,
          // Apple calls the build number the build's version.
          buildNumber: build.attributes.version,
          processingState: build.attributes.processingState,
          expired: build.attributes.expired,
          uploadedDate: build.attributes.uploadedDate,
        };
      }) || [];
    } catch (error: any) {
      console.error('Error getting builds:', error);
      throw new Error(`Failed to fetch builds from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * List all app store versions for an app
   */
  async listAppStoreVersions(appId: string): Promise<AppStoreVersion[]> {
    try {
      const response = await this.makePagedRequest(`/v1/apps/${pathId(appId)}/appStoreVersions?limit=200`);
      return response.data.map(toVersion);
    } catch (error: any) {
      console.error('Error listing app store versions:', error);
      throw new Error(`Failed to fetch app store versions from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * List beta groups for TestFlight
   */
  async listBetaGroups(appId: string): Promise<any[]> {
    try {
      const response = await this.makePagedRequest(`/v1/apps/${pathId(appId)}/betaGroups?limit=200`);
      
      return response.data?.map((group: any) => ({
        id: group.id,
        name: group.attributes.name,
        isInternalGroup: group.attributes.isInternalGroup,
        publicLink: group.attributes.publicLink,
        publicLinkEnabled: group.attributes.publicLinkEnabled,
        publicLinkLimit: group.attributes.publicLinkLimit,
        publicLinkLimitEnabled: group.attributes.publicLinkLimitEnabled,
        createdDate: group.attributes.createdDate,
      })) || [];
    } catch (error: any) {
      console.error('Error listing beta groups:', error);
      throw new Error(`Failed to fetch beta groups from Apple Store Connect: ${error.message}`);
    }
  }

  /**
   * Add a tester to a beta group
   */
  async addTesterToBetaGroup(params: {
    groupId: string;
    email: string;
    firstName?: string;
    lastName?: string;
  }): Promise<any> {
    try {
      let testerId: string;
      try {
        const testerResponse = await this.makeRequest('/v1/betaTesters', {
          method: 'POST',
          body: {
            data: {
              type: 'betaTesters',
              attributes: {
                email: params.email,
                firstName: params.firstName,
                lastName: params.lastName,
              },
              relationships: { betaGroups: { data: [{ type: 'betaGroups', id: params.groupId }] } },
            }
          }
        });
        testerId = testerResponse.data.id;
      } catch (error: any) {
        // If tester already exists, find them and add them to the group
        const query = new URLSearchParams({ 'filter[email]': params.email });
        const existingTesters = await this.makeRequest(`/v1/betaTesters?${query}`);
        if (!existingTesters.data?.length) throw error;
        testerId = existingTesters.data[0].id;
        await this.makeRequest(`/v1/betaGroups/${pathId(params.groupId)}/relationships/betaTesters`, {
          method: 'POST',
          body: { data: [{ type: 'betaTesters', id: testerId }] }
        });
      }

      return {
        success: true,
        testerId,
        groupId: params.groupId,
        email: params.email,
        message: `Successfully added ${params.email} to beta group`,
      };
    } catch (error: any) {
      console.error('Error adding tester to beta group:', error);
      throw new Error(`Failed to add tester to beta group: ${error.message}`);
    }
  }

  /**
   * Update app store version localization (descriptions, keywords, etc.)
   */
  async updateAppStoreVersionLocalization(params: {
    versionId: string;
    locale: string;
    description?: string;
    keywords?: string;
    whatsNew?: string;
    promotionalText?: string;
    supportUrl?: string;
    marketingUrl?: string;
  }): Promise<any> {
    try {
      // First, check if localization exists
      const getEndpoint = `/v1/appStoreVersions/${pathId(params.versionId)}/appStoreVersionLocalizations?limit=200`;
      const existingData = await this.makePagedRequest(getEndpoint);
      
      const existingLocalization = existingData.data?.find(
        (loc: any) => loc.attributes.locale === params.locale
      );

      if (existingLocalization) {
        // Update existing localization
        const updateBody = {
          data: {
            type: 'appStoreVersionLocalizations',
            id: existingLocalization.id,
            attributes: {
              description: params.description,
              keywords: params.keywords,
              whatsNew: params.whatsNew,
              promotionalText: params.promotionalText,
              supportUrl: params.supportUrl,
              marketingUrl: params.marketingUrl,
            }
          }
        };

        const response = await this.makeRequest(
          `/v1/appStoreVersionLocalizations/${pathId(existingLocalization.id)}`,
          {
            method: 'PATCH',
            body: updateBody
          }
        );

        return {
          id: response.data.id,
          locale: response.data.attributes.locale,
          description: response.data.attributes.description,
          keywords: response.data.attributes.keywords,
          whatsNew: response.data.attributes.whatsNew,
          promotionalText: response.data.attributes.promotionalText,
          supportUrl: response.data.attributes.supportUrl,
          marketingUrl: response.data.attributes.marketingUrl,
        };
      } else {
        // Create new localization
        const createBody = {
          data: {
            type: 'appStoreVersionLocalizations',
            attributes: {
              locale: params.locale,
              description: params.description,
              keywords: params.keywords,
              whatsNew: params.whatsNew,
              promotionalText: params.promotionalText,
              supportUrl: params.supportUrl,
              marketingUrl: params.marketingUrl,
            },
            relationships: {
              appStoreVersion: {
                data: {
                  type: 'appStoreVersions',
                  id: params.versionId
                }
              }
            }
          }
        };

        const response = await this.makeRequest('/v1/appStoreVersionLocalizations', {
          method: 'POST',
          body: createBody
        });

        return {
          id: response.data.id,
          locale: response.data.attributes.locale,
          description: response.data.attributes.description,
          keywords: response.data.attributes.keywords,
          whatsNew: response.data.attributes.whatsNew,
          promotionalText: response.data.attributes.promotionalText,
          supportUrl: response.data.attributes.supportUrl,
          marketingUrl: response.data.attributes.marketingUrl,
        };
      }
    } catch (error: any) {
      console.error('Error updating app store version localization:', error);
      throw new Error(`Failed to update app store version localization: ${error.message}`);
    }
  }

  /**
   * Create a new app store version
   */
  async createAppStoreVersion(params: {
    appId: string;
    platform: string;
    versionString: string;
    copyright?: string;
    releaseType?: string;
    earliestReleaseDate?: string;
    buildId?: string;
  }): Promise<AppStoreVersion> {
    try {
      const body = {
        data: {
          type: 'appStoreVersions',
          attributes: {
            platform: params.platform,
            versionString: params.versionString,
            copyright: params.copyright,
            releaseType: params.releaseType || 'MANUAL',
            earliestReleaseDate: params.earliestReleaseDate,
          },
          relationships: {
            app: {
              data: {
                type: 'apps',
                id: params.appId
              }
            }
          }
        }
      };

      // Add build relationship if provided
      if (params.buildId) {
        (body.data.relationships as any).build = {
          data: {
            type: 'builds',
            id: params.buildId
          }
        };
      }

      const response = await this.makeRequest('/v1/appStoreVersions', {
        method: 'POST',
        body
      });

      return toVersion(response.data);
    } catch (error: any) {
      console.error('Error creating app store version:', error);
      throw new Error(`Failed to create app store version: ${error.message}`);
    }
  }

  /**
   * Get customer reviews for an app
   */
  async getCustomerReviews(appId: string, limit: number = 50): Promise<any[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('limit must be from 1 to 200');
    try {
      const data = await this.makeRequest(`/v1/apps/${pathId(appId)}/customerReviews?limit=${limit}&sort=-createdDate`);
      
      return data.data?.map((review: any) => ({
        id: review.id,
        rating: review.attributes.rating,
        title: review.attributes.title,
        body: review.attributes.body,
        reviewerNickname: review.attributes.reviewerNickname,
        territory: review.attributes.territory,
        createdDate: review.attributes.createdDate
      })) || [];
    } catch (error: any) {
      console.error('Error getting customer reviews:', error);
      throw new Error(`Failed to get customer reviews: ${error.message}`);
    }
  }

  /**
   * Get app pricing information
   */
  async getAppPricing(appId: string): Promise<{
    id: string;
    baseTerritory?: string;
    currency?: string;
    prices: AppPrice[];
  } | null> {
    try {
      const schedule = await this.makeRequest(`/v1/apps/${pathId(appId)}/appPriceSchedule?include=baseTerritory`);
      if (!schedule?.data) return null;

      const lists = await Promise.all(
        ['manualPrices', 'automaticPrices'].map((list) =>
          this.makePagedRequest(
            `/v1/appPriceSchedules/${pathId(schedule.data.id)}/${list}?include=appPricePoint,territory&limit=200`
          )
        )
      );
      const baseTerritory = related(schedule, schedule.data, 'baseTerritory');
      return {
        id: schedule.data.id,
        baseTerritory: baseTerritory?.id,
        currency: baseTerritory?.attributes?.currency,
        prices: lists.flatMap((list) =>
          list.data.map((price: any): AppPrice => {
            const pricePoint = related(list, price, 'appPricePoint');
            const territory = related(list, price, 'territory');
            return {
              territory: territory?.id,
              currency: territory?.attributes?.currency,
              customerPrice: pricePoint?.attributes?.customerPrice,
              proceeds: pricePoint?.attributes?.proceeds,
              startDate: price.attributes?.startDate,
              endDate: price.attributes?.endDate,
              manual: price.attributes?.manual,
            };
          })
        ),
      };
    } catch (error: any) {
      console.error('Error getting app pricing:', error);
      throw new Error(`Failed to get app pricing: ${error.message}`);
    }
  }

  /**
   * Get in-app purchases for an app
   */
  async getInAppPurchases(appId: string): Promise<any[]> {
    try {
      const data = await this.makePagedRequest(`/v1/apps/${pathId(appId)}/inAppPurchasesV2?limit=200`);
      
      return data.data?.map((iap: any) => ({
        id: iap.id,
        name: iap.attributes.name,
        productId: iap.attributes.productId,
        state: iap.attributes.state,
        inAppPurchaseType: iap.attributes.inAppPurchaseType,
        reviewNote: iap.attributes.reviewNote,
        familySharable: iap.attributes.familySharable,
        contentHosting: iap.attributes.contentHosting
      })) || [];
    } catch (error: any) {
      console.error('Error getting in-app purchases:', error);
      throw new Error(`Failed to get in-app purchases: ${error.message}`);
    }
  }

  /**
   * Get app availability information
   */
  async getAppAvailability(appId: string): Promise<any> {
    try {
      const data = await this.makeRequest(`/v1/apps/${pathId(appId)}/appAvailabilityV2`);
      if (!data?.data) return null;

      const territories = await this.makePagedRequest(
        `/v2/appAvailabilities/${pathId(data.data.id)}/territoryAvailabilities?include=territory&limit=200`
      );
      const ids = (available: boolean): string[] =>
        territories.data
          .filter((territory: any) => Boolean(territory.attributes?.available) === available)
          .map((territory: any) => territory.relationships?.territory?.data?.id);
      return {
        id: data.data.id,
        availableInNewTerritories: data.data.attributes?.availableInNewTerritories,
        territories: ids(true),
        unavailableTerritories: ids(false)
      };
    } catch (error: any) {
      console.error('Error getting app availability:', error);
      throw new Error(`Failed to get app availability: ${error.message}`);
    }
  }

  /**
   * Get app info details including categories and age rating. An app that is on sale can have a
   * second set, for its next version.
   */
  async getAppInfoDetails(appId: string): Promise<{
    id: string;
    state: string;
    appStoreAgeRating?: string;
    kidsAgeBand?: string;
    categories: Record<(typeof CATEGORIES)[number], string | undefined>;
  }[]> {
    try {
      const query = new URLSearchParams({ include: ['ageRatingDeclaration', ...CATEGORIES].join(','), limit: '200' });
      const data = await this.makePagedRequest(`/v1/apps/${pathId(appId)}/appInfos?${query}`);

      return data.data.map((appInfo: any) => ({
        id: appInfo.id,
        state: appInfo.attributes?.state,
        appStoreAgeRating: appInfo.attributes?.appStoreAgeRating,
        kidsAgeBand: related(data, appInfo, 'ageRatingDeclaration')?.attributes?.kidsAgeBand,
        categories: Object.fromEntries(
          CATEGORIES.map((name) => [name, appInfo.relationships?.[name]?.data?.id])
        ),
      }));
    } catch (error: any) {
      console.error('Error getting app info details:', error);
      throw new Error(`Failed to get app info details: ${error.message}`);
    }
  }
}