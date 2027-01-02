/**
 * Express-based MCP Server using Official MCP TypeScript SDK
 * Implements Apple Store Connect API tools with proper OAuth authentication
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { HttpTransport } from './transport/HttpTransport.js';
import { parseRedirectOrigins } from './auth/redirects.js';
import { AppStoreConnectClient, type AppStoreConfig } from './appstore-client.js';
import dotenv from 'dotenv';
import { VERSION } from './version.js';
import { AppReviewClient } from './review/client.js';
import { callReviewTool, reviewTools } from './review/tools.js';
import { callEndpointTool, endpointTools } from './api/tools.js';
import { excerpt } from './api/output.js';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Load environment variables
dotenv.config();

// Function to get Apple Store config at runtime
function getAppStoreConfig(): AppStoreConfig {
  // Apple Store Connect configuration - handle base64 encoded private key
  let privateKey = process.env.APPLE_PRIVATE_KEY || '';
  if (!privateKey) {
    console.error('❌ APPLE_PRIVATE_KEY environment variable is not set!');
    privateKey = ''; // Prevent crash, will fail when trying to use
  } else {
    privateKey = privateKey.trim();
    console.log('🔑 Private key starts with:', privateKey.substring(0, 30));
    
    // Check if private key is base64 encoded (Vercel stores it this way)
    if (!privateKey.includes('BEGIN PRIVATE KEY')) {
      try {
        const decoded = Buffer.from(privateKey, 'base64').toString('utf-8').trim();
        console.log('📝 Decoded key starts with:', decoded.substring(0, 30));
        if (decoded.includes('BEGIN PRIVATE KEY')) {
          privateKey = decoded;
          console.log('✅ Successfully decoded base64 private key');
        }
      } catch (e) {
        console.error('❌ Failed to decode base64:', e);
        // Not base64, try replacing escaped newlines
        privateKey = privateKey.replace(/\\n/g, '\n');
      }
    } else {
      // Fix any escaped newlines
      privateKey = privateKey.replace(/\\n/g, '\n');
      console.log('✅ Using private key as-is (not base64)');
    }
  }

  const config: AppStoreConfig = {
    keyId: (process.env.APPLE_KEY_ID || '').trim(),
    issuerId: (process.env.APPLE_ISSUER_ID || '').trim(),
    privateKey: privateKey.trim(),
    bundleId: (process.env.APPLE_BUNDLE_ID || '').trim(),
    appStoreId: process.env.APPLE_APP_STORE_ID?.trim(),
    vendorNumber: process.env.APPLE_VENDOR_NUMBER?.trim(),
  };

  console.log('📱 Apple Store Connect Config:');
  console.log('  Key ID:', config.keyId);
  console.log('  Issuer ID:', config.issuerId);
  console.log('  Bundle ID:', config.bundleId);
  console.log('  Private Key:', privateKey ? 'Loaded' : 'Missing');
  
  return config;
}

/**
 * Create and configure MCP Server with Apple Store Connect tools. Set `localFiles` only when
 * the caller is this computer's user: it offers tools that read files from this computer.
 */
function createMcpServer({ localFiles = false }: { localFiles?: boolean } = {}): Server {
  const server = new Server(
    {
      name: 'appstore-connect-server',
      version: VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Initialize Apple Store Connect client
  const appStoreConfig = getAppStoreConfig();
  const appStoreClient = new AppStoreConnectClient(appStoreConfig);
  const appReviewClient = new AppReviewClient(appStoreClient);

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: 'list_apps',
          description: 'List all apps in App Store Connect',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
        {
          name: 'get_app_info',
          description: 'Get detailed information about a specific app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The App Store Connect app ID',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'get_sales_data',
          description: 'Get units and proceeds from a Sales Summary report, in total and by product',
          inputSchema: {
            type: 'object',
            properties: {
              date: {
                type: 'string',
                description: 'Date in YYYY-MM-DD format. Optional for a daily report, which defaults to the newest one',
              },
              frequency: {
                type: 'string',
                description: 'The period that the report covers (default: DAILY)',
                enum: ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'],
              },
              vendorNumber: {
                type: 'string',
                description: 'Your vendor number (default: the APPLE_VENDOR_NUMBER environment variable)',
              },
            },
          },
        },
        {
          name: 'get_analytics',
          description:
            'List the analytics reports Apple generates for an app (downloads, engagement, sessions, crashes, performance and more), or download one as tab-separated text by passing its reportId',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The App Store Connect app ID, to list its reports',
              },
              reportId: {
                type: 'string',
                description: 'The ID of a report to download, from the list',
              },
              granularity: {
                type: 'string',
                description: 'Download daily, weekly or monthly data',
                enum: ['DAILY', 'WEEKLY', 'MONTHLY'],
              },
              processingDate: {
                type: 'string',
                description: 'Download the data Apple added on this date, in YYYY-MM-DD format (default: the newest)',
              },
              offset: {
                type: 'integer',
                description: 'Where to continue a long report, as given at the end of the last part',
              },
            },
          },
        },
        {
          name: 'get_builds',
          description: 'Get the 50 newest TestFlight builds for an app, newest first',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The App Store Connect app ID',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'create_app_store_version',
          description: 'Create a new app store version for an app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
              platform: {
                type: 'string',
                description: 'The platform (IOS, MAC_OS, TV_OS, VISION_OS)',
                enum: ['IOS', 'MAC_OS', 'TV_OS', 'VISION_OS'],
              },
              versionString: {
                type: 'string',
                description: 'Version string in format X.Y or X.Y.Z (e.g., "1.0" or "1.0.0")',
              },
              copyright: {
                type: 'string',
                description: 'Copyright text for this version (optional)',
              },
              releaseType: {
                type: 'string',
                description: 'How the app should be released (optional)',
                enum: ['MANUAL', 'AFTER_APPROVAL', 'SCHEDULED'],
              },
              earliestReleaseDate: {
                type: 'string',
                description: 'ISO 8601 date string for scheduled release (required when releaseType is SCHEDULED)',
              },
              buildId: {
                type: 'string',
                description: 'ID of the build to associate with this version (optional)',
              },
            },
            required: ['appId', 'platform', 'versionString'],
          },
        },
        {
          name: 'list_app_store_versions',
          description: 'List all app store versions for an app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'update_app_store_version_localization',
          description: 'Update app store version localization (descriptions, keywords, what\'s new)',
          inputSchema: {
            type: 'object',
            properties: {
              versionId: {
                type: 'string',
                description: 'The ID of the app store version',
              },
              locale: {
                type: 'string',
                description: 'The locale code (e.g., "en-US", "es-ES", "fr-FR")',
              },
              description: {
                type: 'string',
                description: 'App description for this locale (4000 chars max)',
              },
              keywords: {
                type: 'string',
                description: 'Keywords for app store search (100 chars max)',
              },
              whatsNew: {
                type: 'string',
                description: 'Release notes / what\'s new text (4000 chars max)',
              },
              promotionalText: {
                type: 'string',
                description: 'Promotional text (170 chars max)',
              },
              supportUrl: {
                type: 'string',
                description: 'Support URL for this locale',
              },
              marketingUrl: {
                type: 'string',
                description: 'Marketing URL for this locale',
              },
            },
            required: ['versionId', 'locale'],
          },
        },
        {
          name: 'list_beta_groups',
          description: 'List all TestFlight beta groups for an app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'add_tester_to_beta_group',
          description: 'Add a tester to a TestFlight beta group',
          inputSchema: {
            type: 'object',
            properties: {
              groupId: {
                type: 'string',
                description: 'The ID of the beta group',
              },
              email: {
                type: 'string',
                description: 'Email address of the tester',
              },
              firstName: {
                type: 'string',
                description: 'First name of the tester (optional)',
              },
              lastName: {
                type: 'string',
                description: 'Last name of the tester (optional)',
              },
            },
            required: ['groupId', 'email'],
          },
        },
        {
          name: 'get_customer_reviews',
          description: 'Get customer reviews for an app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
              limit: {
                type: 'number',
                description: 'Maximum number of reviews to return (default: 50, at most 200)',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'get_app_pricing',
          description: 'Get app pricing information',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'get_in_app_purchases',
          description: 'Get in-app purchases for an app',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'get_app_availability',
          description: 'Get app availability information',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        {
          name: 'get_app_info_details',
          description: 'Get detailed app info including categories and age rating',
          inputSchema: {
            type: 'object',
            properties: {
              appId: {
                type: 'string',
                description: 'The ID of the app',
              },
            },
            required: ['appId'],
          },
        },
        ...reviewTools({ localFiles }),
        ...endpointTools({ localFiles }),
      ],
    };
  });

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    try {
      switch (name) {
        case 'list_apps': {
          const apps = await appStoreClient.listApps();
          return {
            content: [
              {
                type: 'text',
                text: `Found ${apps.length} apps:\n\n${apps
                  .map(
                    (app) =>
                      `• ${app.name} (${app.bundleId})\n  App ID: ${app.id}\n  SKU: ${app.sku}\n  Primary Locale: ${app.primaryLocale}`
                  )
                  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'get_app_info': {
          const { appId } = args as { appId: string };
          const appInfo = await appStoreClient.getAppInfo(appId);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: 'text',
                  text: `App not found with ID: ${appId}`,
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text',
                text: `App Information:
• Name: ${appInfo.name}
• Bundle ID: ${appInfo.bundleId}
• App ID: ${appInfo.id}
• SKU: ${appInfo.sku}
• Primary Locale: ${appInfo.primaryLocale}
• Content Rights: ${appInfo.contentRightsDeclaration || 'Not declared'}`,
              },
            ],
          };
        }

        case 'get_sales_data': {
          const sales = await appStoreClient.getSalesData(
            args as { date?: string; frequency?: string; vendorNumber?: string }
          );
          const money = (proceeds: Record<string, number>) =>
            Object.entries(proceeds)
              .map(([currency, amount]) => `${currency} ${amount.toFixed(2)}`)
              .join(', ') || 'none';

          return {
            content: [
              {
                type: 'text',
                text: excerpt(`Sales from ${sales.from ?? 'unknown'} to ${sales.to ?? 'unknown'}:
• Units: ${sales.units} (sales, downloads, redownloads and updates)
• Proceeds: ${money(sales.proceeds)}

${sales.products
  .map(
    (product, index) =>
      `${index + 1}. ${product.title} (SKU ${product.sku}, product type ${product.type})
   • Units: ${product.units}
   • Proceeds: ${money(product.proceeds)}`
  )
  .join('\n\n')}`),
              },
            ],
          };
        }

        case 'get_analytics': {
          const { appId, reportId, granularity, processingDate, offset } = args as {
            appId?: string;
            reportId?: string;
            granularity?: string;
            processingDate?: string;
            offset?: number;
          };

          if (reportId) {
            const report = await appStoreClient.getAnalyticsReport({ reportId, granularity, processingDate });
            const text = report
              ? `${report.granularity} report processed on ${report.processingDate}:\n\n${report.text}`
              : 'Apple has no data for this report yet, or none for that granularity and date.';
            return { content: [{ type: 'text', text: excerpt(text, offset) }] };
          }
          if (!appId) throw new Error('Pass appId to list reports, or reportId to download one');

          const requests = await appStoreClient.listAnalyticsReports(appId);
          return {
            content: [
              {
                type: 'text',
                text: requests.length === 0
                  ? `Nobody has asked Apple to generate analytics reports for app ${appId}. To start, call write_endpoint with endpoint "POST /v1/analyticsReportRequests" and accessType ONGOING, which needs an API key with the Admin role. The first reports take 1 to 2 days.`
                  : requests
                      .map(
                        (request) => `Report request ${request.id} (${request.accessType}${request.stoppedDueToInactivity ? ', stopped by Apple as nobody used it' : ''}):
${request.reports.length === 0 ? 'No reports yet. The first take 1 to 2 days.' : request.reports
  .map((report: any) => `• ${report.category}: ${report.name} (report ID ${report.id})`)
  .join('\n')}`
                      )
                      .join('\n\n'),
              },
            ],
          };
        }

        case 'get_builds': {
          const { appId } = args as { appId: string };
          const builds = await appStoreClient.getBuilds(appId);

          return {
            content: [
              {
                type: 'text',
                text: `TestFlight Builds for App ${appId}:

${builds
  .map(
    (build, index) =>
      `${index + 1}. Version ${build.version ?? 'unknown'} (Build ${build.buildNumber})
   • Platform: ${build.platform ?? 'unknown'}
   • Processing State: ${build.processingState}${build.expired ? ' (expired)' : ''}
   • Uploaded: ${new Date(build.uploadedDate).toLocaleDateString()}
   • Build ID: ${build.id}`
  )
  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'create_app_store_version': {
          const { 
            appId, 
            platform, 
            versionString, 
            copyright, 
            releaseType, 
            earliestReleaseDate,
            buildId 
          } = args as { 
            appId: string;
            platform: string;
            versionString: string;
            copyright?: string;
            releaseType?: string;
            earliestReleaseDate?: string;
            buildId?: string;
          };

          const version = await appStoreClient.createAppStoreVersion({
            appId,
            platform,
            versionString,
            copyright,
            releaseType,
            earliestReleaseDate,
            buildId,
          });

          return {
            content: [
              {
                type: 'text',
                text: `✅ App Store Version Created Successfully:
• Version: ${version.versionString}
• Platform: ${version.platform}
• State: ${version.state}
• Release Type: ${version.releaseType || 'MANUAL'}
• Version ID: ${version.id}
${version.earliestReleaseDate ? `• Scheduled Release: ${version.earliestReleaseDate}` : ''}
${version.copyright ? `• Copyright: ${version.copyright}` : ''}
• Created: ${new Date(version.createdDate).toLocaleString()}`,
              },
            ],
          };
        }

        case 'list_app_store_versions': {
          const { appId } = args as { appId: string };
          const versions = await appStoreClient.listAppStoreVersions(appId);

          if (versions.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No app store versions found for app ID: ${appId}`,
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text',
                text: `📱 App Store Versions for App ${appId}:

${versions
  .map(
    (version, index) =>
      `${index + 1}. Version ${version.versionString}
   • Platform: ${version.platform}
   • State: ${version.state}
   • Release Type: ${version.releaseType || 'MANUAL'}
   • Version ID: ${version.id}
   ${version.earliestReleaseDate ? `• Scheduled: ${new Date(version.earliestReleaseDate).toLocaleDateString()}` : ''}
   ${version.copyright ? `• Copyright: ${version.copyright}` : ''}
   • Created: ${new Date(version.createdDate).toLocaleDateString()}`
  )
  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'update_app_store_version_localization': {
          const {
            versionId,
            locale,
            description,
            keywords,
            whatsNew,
            promotionalText,
            supportUrl,
            marketingUrl,
          } = args as {
            versionId: string;
            locale: string;
            description?: string;
            keywords?: string;
            whatsNew?: string;
            promotionalText?: string;
            supportUrl?: string;
            marketingUrl?: string;
          };

          const localization = await appStoreClient.updateAppStoreVersionLocalization({
            versionId,
            locale,
            description,
            keywords,
            whatsNew,
            promotionalText,
            supportUrl,
            marketingUrl,
          });

          return {
            content: [
              {
                type: 'text',
                text: `✅ App Store Version Localization Updated:
• Version ID: ${versionId}
• Locale: ${locale}
• Localization ID: ${localization.id}
${description ? `• Description: ${description.substring(0, 100)}...` : ''}
${keywords ? `• Keywords: ${keywords}` : ''}
${whatsNew ? `• What's New: ${whatsNew.substring(0, 100)}...` : ''}
${promotionalText ? `• Promotional Text: ${promotionalText}` : ''}
${supportUrl ? `• Support URL: ${supportUrl}` : ''}
${marketingUrl ? `• Marketing URL: ${marketingUrl}` : ''}`,
              },
            ],
          };
        }

        case 'list_beta_groups': {
          const { appId } = args as { appId: string };
          const groups = await appStoreClient.listBetaGroups(appId);

          if (groups.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No beta groups found for app ID: ${appId}`,
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text',
                text: `🧪 TestFlight Beta Groups for App ${appId}:

${groups
  .map(
    (group, index) =>
      `${index + 1}. ${group.name}
   • Group ID: ${group.id}
   • Type: ${group.isInternalGroup ? 'Internal' : 'External'}
   ${group.publicLinkEnabled ? `• Public Link: ${group.publicLink}` : ''}
   ${group.publicLinkLimitEnabled ? `• Limit: ${group.publicLinkLimit} testers` : ''}
   • Created: ${new Date(group.createdDate).toLocaleDateString()}`
  )
  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'add_tester_to_beta_group': {
          const { groupId, email, firstName, lastName } = args as {
            groupId: string;
            email: string;
            firstName?: string;
            lastName?: string;
          };

          const result = await appStoreClient.addTesterToBetaGroup({
            groupId,
            email,
            firstName,
            lastName,
          });

          return {
            content: [
              {
                type: 'text',
                text: `✅ ${result.message}
• Email: ${result.email}
• Group ID: ${result.groupId}
• Tester ID: ${result.testerId}
${firstName || lastName ? `• Name: ${firstName || ''} ${lastName || ''}` : ''}`,
              },
            ],
          };
        }

        case 'get_customer_reviews': {
          const { appId, limit } = args as {
            appId: string;
            limit?: number;
          };

          const reviews = await appStoreClient.getCustomerReviews(appId, limit ?? 50);

          return {
            content: [
              {
                type: 'text',
                text: `📝 Customer Reviews for App ${appId}:

${reviews.length === 0 ? 'No reviews found.' : reviews
  .map(
    (review, index) =>
      `${index + 1}. ${review.title || 'Untitled'}
   • Rating: ${'⭐'.repeat(review.rating)}
   • Reviewer: ${review.reviewerNickname}
   • Territory: ${review.territory}
   • Date: ${new Date(review.createdDate).toLocaleDateString()}
   ${review.body ? `• Review: ${review.body.substring(0, 200)}${review.body.length > 200 ? '...' : ''}` : ''}`
  )
  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'get_app_pricing': {
          const { appId } = args as {
            appId: string;
          };

          const pricing = await appStoreClient.getAppPricing(appId);

          return {
            content: [
              {
                type: 'text',
                text: pricing ? `💰 App Pricing for App ${appId}:

• Base Territory: ${pricing.baseTerritory}
• Currency: ${pricing.currency}

${pricing.prices.length === 0 ? 'No pricing data available.' : pricing.prices
  .map(
    (price) =>
      `• ${price.territory}: ${price.currency} ${price.customerPrice} (proceeds ${price.proceeds}${price.manual ? ', set by you' : ''}${price.startDate ? `, from ${price.startDate}` : ''}${price.endDate ? `, until ${price.endDate}` : ''})`
  )
  .join('\n')}` : `No pricing information found for app ${appId}.`,
              },
            ],
          };
        }

        case 'get_in_app_purchases': {
          const { appId } = args as {
            appId: string;
          };

          const purchases = await appStoreClient.getInAppPurchases(appId);

          return {
            content: [
              {
                type: 'text',
                text: `🛒 In-App Purchases for App ${appId}:

${purchases.length === 0 ? 'No in-app purchases found.' : purchases
  .map(
    (iap, index) =>
      `${index + 1}. ${iap.name}
   • ID: ${iap.id}
   • Product ID: ${iap.productId}
   • Type: ${iap.inAppPurchaseType}
   • State: ${iap.state}
   • Family Sharable: ${iap.familySharable ? 'Yes' : 'No'}
   ${iap.reviewNote ? `• Review Note: ${iap.reviewNote}` : ''}`
  )
  .join('\n\n')}`,
              },
            ],
          };
        }

        case 'get_app_availability': {
          const { appId } = args as {
            appId: string;
          };

          const availability = await appStoreClient.getAppAvailability(appId);

          return {
            content: [
              {
                type: 'text',
                text: availability ? `🌍 App Availability for App ${appId}:

• Available in New Territories: ${availability.availableInNewTerritories ? 'Yes' : 'No'}

Available in ${availability.territories.length} territories: ${availability.territories.join(', ') || 'none'}
Not available in ${availability.unavailableTerritories.length} territories: ${availability.unavailableTerritories.join(', ') || 'none'}` : `No availability information found for app ${appId}.`,
              },
            ],
          };
        }

        case 'get_app_info_details': {
          const { appId } = args as {
            appId: string;
          };

          const details = await appStoreClient.getAppInfoDetails(appId);

          return {
            content: [
              {
                type: 'text',
                text: details.length > 0 ? `ℹ️  Detailed App Info for App ${appId}:

${details
  .map(
    (info) => `App Info ${info.id}
• State: ${info.state}
• Age Rating: ${info.appStoreAgeRating || 'Not set'}
${info.kidsAgeBand ? `• Kids Age Band: ${info.kidsAgeBand}\n` : ''}• Primary Category: ${info.categories.primaryCategory || 'Not set'}
• Primary Subcategories: ${[info.categories.primarySubcategoryOne, info.categories.primarySubcategoryTwo].filter(Boolean).join(', ') || 'None'}
• Secondary Category: ${info.categories.secondaryCategory || 'Not set'}
• Secondary Subcategories: ${[info.categories.secondarySubcategoryOne, info.categories.secondarySubcategoryTwo].filter(Boolean).join(', ') || 'None'}`
  )
  .join('\n\n')}` : `No detailed info found for app ${appId}.`,
              },
            ],
          };
        }

        default: {
          const text =
            (await callReviewTool(appReviewClient, name, args, { localFiles })) ??
            (await callEndpointTool(appStoreClient, name, args, { localFiles }));
          if (text === undefined) throw new Error(`Unknown tool: ${name}`);
          return { content: [{ type: 'text', text }] };
        }
      }
    } catch (error) {
      console.error(`Error executing tool ${name}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${name}: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  });

  return server;
}

/**
 * Start the MCP server with dual transport support (STDIO + HTTP)
 */
export async function main() {
  console.log('🚀 Starting Apple Store Connect MCP Server...');
  
  // Validate required environment variables
  const requiredEnvVars = ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_PRIVATE_KEY', 'APPLE_BUNDLE_ID'];
  const missing = requiredEnvVars.filter(envVar => !process.env[envVar]);
  
  if (missing.length > 0) {
    console.error('❌ Missing required environment variables:', missing);
    process.exit(1);
  }

  // Create HTTP transport with OAuth (like KMSmcp)
  console.log('🌐 Starting HTTP transport...');
  const httpTransport = new HttpTransport({
    port: parseInt(process.env.PORT || '3001', 10),
    host: process.env.HOST,
    authToken: process.env.MCP_AUTH_TOKEN?.trim(),
    cors: {
      origin: process.env.CORS_ORIGIN || '*',
      credentials: true,
    },
    oauth: process.env.OAUTH_ENABLED === 'true' ? {
      enabled: true,
      issuer: process.env.STYTCH_PROJECT_DOMAIN || 'https://test.stytch.com',
      audience: process.env.STYTCH_PROJECT_ID || 'default-audience',
      jwksUri: process.env.STYTCH_JWKS_URI || `${process.env.STYTCH_PROJECT_DOMAIN || 'https://test.stytch.com'}/.well-known/jwks.json`,
      managementClientId: process.env.AUTH0_MANAGEMENT_CLIENT_ID?.trim(),
      managementClientSecret: process.env.AUTH0_MANAGEMENT_CLIENT_SECRET?.trim(),
      redirectOrigins: parseRedirectOrigins(process.env.OAUTH_REDIRECT_ORIGINS),
    } : undefined,
  });

  // Set MCP server factory for HTTP transport
  httpTransport.setMcpServerFactory(() => createMcpServer());

  try {
    await httpTransport.start();
    console.log('✅ Apple Store Connect MCP Server is running!');
    console.log(`📱 Bundle ID: ${process.env.APPLE_BUNDLE_ID || 'Not configured'}`);
    console.log(`🔑 OAuth Authentication: ${process.env.OAUTH_ENABLED === 'true' ? 'Enabled' : 'Disabled'}`);
    if (process.env.OAUTH_ENABLED === 'true') {
      console.log(`🔐 OAuth Issuer: ${process.env.STYTCH_PROJECT_DOMAIN || 'https://test.stytch.com'}`);
      console.log(`👥 OAuth Audience: ${process.env.STYTCH_PROJECT_ID}`);
    }
  } catch (error) {
    console.error('❌ Failed to start server:', error instanceof Error ? error.message : error);
    process.exit(1);
  }

  // Handle graceful shutdown
  process.on('SIGINT', async () => {
    console.log('\n🔌 Shutting down gracefully...');
    await httpTransport.stop();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.log('\n🔌 Shutting down gracefully...');
    await httpTransport.stop();
    process.exit(0);
  });
}

// Start the server if this file is run directly
function isRunDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isRunDirectly()) {
  main().catch((error) => {
    console.error('💥 Server crashed:', error);
    process.exit(1);
  });
}

export { createMcpServer };