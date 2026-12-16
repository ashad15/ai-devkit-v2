// secret-patterns.mjs: the rule pack secrets-sweep.mjs applies.
//
// Most rules are adapted from open-source secret scanners, kept under their licences:
//   GL   gitleaks            https://github.com/gitleaks/gitleaks             MIT, (c) 2019 Zachary Rice
//   BL   betterleaks         (MIT successor of gitleaks)                       MIT
//   GLab GitLab secret detection rules (gitlab-org/security-products)         MIT
//   MS   Microsoft security-utilities (CASK / identifiable keys)              MIT, (c) Microsoft
//   DS   Yelp detect-secrets                                                  Apache-2.0
//   KF   MongoDB Kingfisher (placeholder words)                               Apache-2.0
//   OWN  written for this kit
// No TruffleHog (AGPL) pattern is included. Regexes were converted from RE2 to JavaScript:
// inline (?i:…) groups are spelled as character classes, since Node 22 has no regex modifiers.
//
// Rule fields: id, description, severity (critical|high|medium|low), confidence
// (high = exact vendor format, medium = format + context, low = generic), keywords (lower-case
// prefilter: a line must contain one), re (the RegExp; group 1 or `group` is the secret),
// entropy ('auto' or a number), allow (regexes that, matching the secret, drop the hit),
// near ({ re, window }: must also appear within ±window lines), paths (only files matching),
// validate ('github-crc32' | 'jwt' | 'pem'), mask ('prefix' | 'uri' | 'pem' | 'jwt' | 'config'),
// config (true: a risky construct, not a value — no entropy or placeholder filtering),
// lockfiles (true: also scanned in lockfiles), scope ('all' | 'tree': generic rules run only on
// files in the working tree, never on history or minified build output), lowIf (a regex on the
// whole match that lowers severity to low, e.g. localhost database URLs), demoteIf (same, to medium).

const END = String.raw`(?:[\x60'"\s;]|\\[nr]|$)`
/** gitleaks' "key = value" context macro, case-insensitive. */
const ctx = (key, value) =>
  new RegExp(String.raw`[\w.-]{0,50}?(?:${key})(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(${value})${END}`, 'i')
const re = (source, flags = '') => new RegExp(source, flags)

export default {
  version: '2026-12-08',
  source: 'gitleaks/betterleaks/GitLab/Microsoft/detect-secrets/Kingfisher (MIT/Apache-2.0) + own rules',
  rules: [
    // ---- cloud and infrastructure ----------------------------------------------------------------
    { id: 'aws-access-token', description: 'AWS access key id', severity: 'critical', confidence: 'high', keywords: ['akia', 'asia', 'a3t', 'abia', 'acca'], re: /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/, allow: [/EXAMPLE$/], mask: 'prefix', src: 'GL' },
    { id: 'aws-secret-access-key', description: 'AWS secret access key', severity: 'critical', confidence: 'medium', keywords: ['secret', 'access', 'key', 'token'], re: re(String.raw`(?:secret|access|key|token)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([A-Za-z0-9/+=]{40})(?:\\?['"\x60]|[\s;)]|\\[nr]|$)`, 'i'), entropy: 4, near: { re: /AKIA|ASIA|aws/i, window: 5 }, allow: [/EXAMPLEKEY$/], src: 'BL' },
    { id: 'aws-session-token', description: 'AWS session token', severity: 'high', confidence: 'high', keywords: ['fwogzxivyxdze', 'iqojb3jpz2lux2vj', 'fqodyxdze'], re: /\b((?:FwoGZXIvYXdzE|IQoJb3JpZ2luX2VjE|FQoDYXdzE)[A-Za-z0-9+/]{180,1000}={0,2})/, src: 'GLab' },
    { id: 'aws-bedrock-key', description: 'AWS Bedrock API key', severity: 'high', confidence: 'high', keywords: ['absk'], re: re(String.raw`\b(ABSK[A-Za-z0-9+/]{109,269}={0,2})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'gcp-api-key', description: 'Google API key (AIza) — may carry Gemini or other paid APIs', severity: 'medium', confidence: 'high', keywords: ['aiza'], re: re(String.raw`\b(AIza[\w-]{35})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'gcp-service-account', description: 'Google service-account JSON with a private key', severity: 'critical', confidence: 'high', keywords: ['service_account'], re: /"type"\s*:\s*"(service_account)"/, near: { re: /"private_key"\s*:\s*"-----BEGIN/, window: 40 }, config: true, src: 'OWN' },
    { id: 'gcp-oauth-secret', description: 'Google OAuth client secret', severity: 'high', confidence: 'high', keywords: ['gocspx-'], re: /\b(GOCSPX-[a-zA-Z0-9_-]{28})/, mask: 'prefix', src: 'GLab' },
    { id: 'gcp-gemini-express', description: 'Google Gemini express key', severity: 'high', confidence: 'high', keywords: ['aq.ab8rn6'], re: /\b(AQ\.Ab8RN6[A-Za-z0-9_-]{44})\b/, mask: 'prefix', src: 'BL' },
    { id: 'google-oauth-access', description: 'Google OAuth access token (short-lived)', severity: 'medium', confidence: 'high', keywords: ['ya29.'], re: /\b(ya29\.[0-9A-Za-z_-]{20,})/, mask: 'prefix', src: 'OWN' },
    { id: 'azure-ad-client-secret', description: 'Azure AD (Entra) client secret', severity: 'critical', confidence: 'high', keywords: ['q~'], re: /(?:^|[\\'"\x60\s>=:(,)])([a-zA-Z0-9_~.]{3}\dQ~[a-zA-Z0-9_~.-]{31,34})(?:$|[\\'"\x60\s<),])/, src: 'GL' },
    { id: 'azure-storage-key', description: 'Azure storage account key', severity: 'critical', confidence: 'medium', keywords: ['accountkey', 'key'], re: /\b(?:AccountKey|(?:azure[_\s.-]*)?(?:storage[_\s.-]*)?(?:account[_\s.-]*)?(?:access[_\s.-]*)?key)\b[\s\S]{0,24}?([A-Za-z0-9+/]{86}==)/i, src: 'BL' },
    { id: 'azure-identifiable-key', description: 'Azure storage / Cosmos DB identifiable key', severity: 'critical', confidence: 'high', keywords: ['+ast', 'acdb'], re: /([A-Za-z0-9+/]{76}(?:\+ASt|ACDb)[A-Za-z0-9+/]{5}[AQgw]==)/, src: 'MS' },
    { id: 'azure-servicebus-connection', description: 'Azure Service Bus connection string', severity: 'critical', confidence: 'high', keywords: ['endpoint=sb://'], re: /Endpoint=sb:\/\/[a-z0-9-]+\.servicebus\.windows\.net\/;SharedAccessKeyName=[^;=\s'"]{1,128};SharedAccessKey=([A-Za-z0-9+/]{32,100}={0,2})/i, src: 'BL' },
    { id: 'azure-sas-signature', description: 'Azure SAS URL signature', severity: 'high', confidence: 'high', keywords: ['sig='], re: /\.(?:azure|windows)\.net\/.{0,64}\?.{0,128}sig=([a-zA-Z0-9%]{43,73}%3[dD])/, src: 'GLab' },
    { id: 'azure-cask-key', description: 'Azure CASK key (DevOps PAT, Azure OpenAI, …)', severity: 'high', confidence: 'high', keywords: ['jqqj'], re: /([A-Za-z0-9]{52}JQQJ9(?:9|D|H)[A-Za-z0-9][A-L][A-Za-z0-9]{16}[A-Za-z][A-Za-z0-9]{7}(?:[A-Za-z0-9]{2}==)?)/, src: 'MS' },
    { id: 'azure-openai-key', description: 'Azure OpenAI key (legacy hex)', severity: 'high', confidence: 'medium', keywords: ['openai'], re: ctx(String.raw`azure[_.-]?openai`, '[a-f0-9]{32}'), src: 'OWN' },
    { id: 'hashicorp-vault-token', description: 'HashiCorp Vault token', severity: 'critical', confidence: 'high', keywords: ['hvs.', 'hvb.'], re: re(String.raw`\b((?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300}))${END}`), mask: 'prefix', src: 'GL' },
    { id: 'hashicorp-vault-legacy', description: 'HashiCorp Vault legacy token', severity: 'high', confidence: 'medium', keywords: ['s.'], re: re(String.raw`\b(s\.[a-zA-Z0-9]{24})${END}`), near: { re: /vault/i, window: 3 }, allow: [/^s\.[A-Za-z]{24}$/], src: 'GL' },
    { id: 'terraform-cloud-token', description: 'Terraform Cloud / HCP token', severity: 'critical', confidence: 'high', keywords: ['atlasv1'], re: /([a-z0-9]{14}\.atlasv1\.[a-z0-9\-_=]{60,70})/i, src: 'GL' },
    { id: 'doppler-token', description: 'Doppler token', severity: 'critical', confidence: 'high', keywords: ['dp.pt.'], re: /\b(dp\.pt\.[a-zA-Z0-9]{43})/, mask: 'prefix', src: 'GL' },
    { id: 'pulumi-token', description: 'Pulumi access token', severity: 'critical', confidence: 'high', keywords: ['pul-'], re: /\b(pul-[a-f0-9]{40})/, mask: 'prefix', src: 'GL' },
    { id: 'digitalocean-token', description: 'DigitalOcean token', severity: 'critical', confidence: 'high', keywords: ['dop_v1_', 'doo_v1_', 'dor_v1_'], re: /\b(do[opr]_v1_[a-f0-9]{64})/, mask: 'prefix', src: 'GL' },
    { id: 'databricks-token', description: 'Databricks token', severity: 'critical', confidence: 'high', keywords: ['dapi'], re: /\b(dapi[a-f0-9]{32}(?:-\d)?)\b/, mask: 'prefix', src: 'GL' },
    { id: 'heroku-key', description: 'Heroku API key', severity: 'critical', confidence: 'high', keywords: ['hrku-'], re: /\b(HRKU-AA[0-9a-zA-Z_-]{58})/, mask: 'prefix', src: 'GL' },
    { id: 'onepassword-token', description: '1Password service-account token', severity: 'critical', confidence: 'high', keywords: ['ops_'], re: /\b(ops_eyJ[a-zA-Z0-9+/]{250,}={0,3})/, mask: 'prefix', src: 'GL' },
    { id: 'age-secret-key', description: 'age encryption secret key', severity: 'critical', confidence: 'high', keywords: ['age-secret-key-1'], re: /(AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58})/, mask: 'prefix', src: 'GL' },

    // ---- source control, registries, supply chain -------------------------------------------------
    { id: 'github-token', description: 'GitHub token (classic PAT, OAuth, user-to-server, server-to-server, refresh)', severity: 'critical', confidence: 'high', keywords: ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'], re: /\b(gh[pousr]_[0-9a-zA-Z]{36})\b/, validate: 'github-crc32', mask: 'prefix', src: 'GL' },
    { id: 'github-fine-grained-pat', description: 'GitHub fine-grained PAT', severity: 'critical', confidence: 'high', keywords: ['github_pat_'], re: /\b(github_pat_\w{82})/, mask: 'prefix', src: 'GL' },
    { id: 'gitlab-pat', description: 'GitLab personal access token', severity: 'critical', confidence: 'high', keywords: ['glpat-'], re: /\b(glpat-[0-9a-zA-Z_-]{27,300}\.[0-9a-z]{2}[0-9a-z]{7}|glpat-[\w-]{20})\b/, mask: 'prefix', src: 'GL' },
    { id: 'gitlab-token', description: 'GitLab deploy/runner/feed/agent/CI token', severity: 'high', confidence: 'high', keywords: ['gldt-', 'glrt-', 'glft-', 'glsoat-', 'glffct-', 'glptt-', 'glimt-', 'glagent-', 'gloas-', 'glcbt-', 'gr1348941'], re: /\b(gl(?:dt|rt|ft|soat|ffct)-[0-9a-zA-Z_-]{20}|glptt-[0-9a-f]{40}|glimt-[0-9a-zA-Z_-]{25}|glagent-[0-9a-zA-Z_-]{50}|gloas-[0-9a-zA-Z_-]{64}|glcbt-[0-9a-zA-Z]{1,5}_[0-9a-zA-Z_-]{20}|GR1348941[\w-]{20})/, mask: 'prefix', src: 'GL' },
    { id: 'bitbucket-token', description: 'Bitbucket token', severity: 'high', confidence: 'high', keywords: ['bbdc-'], re: /\b(BBDC-[A-Za-z0-9+/=]{32,})/, mask: 'prefix', src: 'BL' },
    { id: 'bitbucket-secret', description: 'Bitbucket client secret', severity: 'high', confidence: 'medium', keywords: ['bitbucket'], re: ctx('bitbucket', '[a-z0-9=_-]{64}'), src: 'GL' },
    { id: 'atlassian-api-token', description: 'Atlassian API token', severity: 'high', confidence: 'high', keywords: ['atatt3'], re: re(String.raw`\b(ATATT3[A-Za-z0-9_\-=]{186})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'atlassian-api-token-legacy', description: 'Atlassian/Jira/Confluence API token (context)', severity: 'high', confidence: 'medium', keywords: ['atlassian', 'confluence', 'jira'], re: ctx('atlassian|confluence|jira', '[a-z0-9]{20}[a-f0-9]{4}'), src: 'GL' },
    { id: 'npm-access-token', description: 'npm access token', severity: 'critical', confidence: 'high', keywords: ['npm_'], re: re(String.raw`\b(npm_[a-zA-Z0-9]{36})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'npmrc-auth', description: 'Registry credential in .npmrc', severity: 'critical', confidence: 'high', keywords: ['_authtoken', '_auth', '_password'], re: /^\s*(?:\S*:)?_(?:authToken|auth|password)\s*=\s*(\S+)/im, lockfiles: false, src: 'OWN' },
    { id: 'yarnrc-auth', description: 'Registry credential in .yarnrc.yml', severity: 'critical', confidence: 'high', keywords: ['npmauth'], re: /^\s*npmAuth(?:Token|Ident)\s*:\s*['"]?([^'"\s]+)/im, src: 'OWN' },
    { id: 'pypi-upload-token', description: 'PyPI upload token', severity: 'critical', confidence: 'high', keywords: ['pypi-ageichlwas5vcmc'], re: /(pypi-AgEIcHlwaS5vcmc[\w-]{50,1000})/, mask: 'prefix', src: 'GL' },
    { id: 'nuget-api-key', description: 'NuGet API key', severity: 'high', confidence: 'high', keywords: ['oy2'], re: /\b(oy2[a-pA-P][a-zA-Z2-7]{15}[aqAQ][a-zA-Z2-7]{25}[aeimquy4AEIMQUY])/, src: 'BL' },
    { id: 'nuget-config-password', description: 'Password in NuGet.Config', severity: 'high', confidence: 'high', keywords: ['<add key='], re: /<add key="(?:(?:ClearText)?Password)"\s*value="(.{8,})"\s*\/>/i, src: 'GL' },
    { id: 'rubygems-token', description: 'RubyGems API token', severity: 'critical', confidence: 'high', keywords: ['rubygems_'], re: re(String.raw`\b(rubygems_[a-f0-9]{48})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'dockerhub-token', description: 'Docker Hub token', severity: 'critical', confidence: 'high', keywords: ['dckr_'], re: /\b(dckr_(?:pat_[A-Za-z0-9_-]{27}|oat_[A-Za-z0-9_-]{32}))/, mask: 'prefix', src: 'BL' },
    { id: 'docker-config-auth', description: 'Registry auth in docker config', severity: 'high', confidence: 'high', keywords: ['"auth"'], re: /"auth"\s*:\s*"([A-Za-z0-9+/]{12,}={0,2})"/, paths: /(^|\/)(\.docker\/config\.json|\.dockercfg)$/, src: 'OWN' },
    { id: 'artifactory-token', description: 'JFrog Artifactory token', severity: 'high', confidence: 'high', keywords: ['akcp', 'cmvmd'], re: /\b(AKCp[A-Za-z0-9]{69}|cmVmd[A-Za-z0-9]{59})\b/, mask: 'prefix', src: 'GL' },

    // ---- communication, payments, SaaS ---------------------------------------------------------------
    { id: 'slack-token', description: 'Slack bot/user/app token', severity: 'high', confidence: 'high', keywords: ['xoxb', 'xoxp', 'xoxe', 'xapp'], re: /(xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*|xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}|xapp-\d-[A-Za-z0-9]+-\d+-[a-zA-Z0-9]+)/, mask: 'prefix', src: 'GL' },
    { id: 'slack-legacy-token', description: 'Slack config/legacy token', severity: 'high', confidence: 'high', keywords: ['xoxe', 'xoxs', 'xoxa', 'xoxo', 'xoxr'], re: /(xoxe.xox[bpBP]-\d-[A-Za-z0-9]{163,166}|xoxe-\d-[A-Za-z0-9]{146}|xox[os]-\d+-\d+-\d+-[a-fA-F\d]+|xox[ar]-(?:\d-)?[0-9a-zA-Z]{8,48})/, mask: 'prefix', src: 'GL' },
    { id: 'slack-session', description: 'Slack session token or cookie', severity: 'high', confidence: 'high', keywords: ['xoxd-', 'xoxc-'], re: /(xoxd-[\w/\\+-]{100,}={0,2}|xoxc-\d{9,15}-\d{9,15}-\d{9,15}-[a-f0-9]{64})/, mask: 'prefix', src: 'BL' },
    { id: 'slack-webhook', description: 'Slack incoming webhook', severity: 'medium', confidence: 'high', keywords: ['hooks.slack.com'], re: /((?:https?:\/\/)?hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{43,56})/, src: 'GL' },
    { id: 'teams-webhook', description: 'Microsoft Teams incoming webhook', severity: 'medium', confidence: 'high', keywords: ['webhook.office'], re: /(https:\/\/[a-z0-9]+\.webhook\.office\.com\/webhookb2\/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}\/IncomingWebhook\/[a-z0-9]{32}\/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12})/, src: 'GL' },
    { id: 'teams-workflow-url', description: 'Teams / Power Automate workflow URL with signature', severity: 'medium', confidence: 'medium', keywords: ['logic.azure.com', 'api.powerplatform.com'], re: /https:\/\/[\w.-]+\.(?:logic\.azure\.com|api\.powerplatform\.com)(?::443)?\/\S*?[?&]sig=([A-Za-z0-9%_-]{20,})/, src: 'OWN' },
    { id: 'discord-webhook', description: 'Discord webhook', severity: 'medium', confidence: 'high', keywords: ['discord'], re: /https?:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api(?:\/v[0-9]{1,2})?\/webhooks\/[0-9]{17,19}\/([a-zA-Z0-9_-]{68})/, src: 'BL' },
    { id: 'telegram-bot-token', description: 'Telegram bot token', severity: 'high', confidence: 'medium', keywords: ['telegr'], re: ctx('telegr', '[0-9]{5,16}:A[a-z0-9_-]{34}'), src: 'GL' },
    { id: 'stripe-secret-key', description: 'Stripe secret or restricted key', severity: 'critical', confidence: 'high', keywords: ['sk_live', 'rk_live', 'sk_test', 'rk_test', 'sk_prod', 'rk_prod'], re: re(String.raw`\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})${END}`), demoteIf: /_test_/, mask: 'prefix', src: 'GL' },
    { id: 'stripe-webhook-secret', description: 'Stripe webhook signing secret', severity: 'high', confidence: 'medium', keywords: ['whsec_'], re: /\b(whsec_[A-Za-z0-9]{24,})/, mask: 'prefix', src: 'OWN' },
    { id: 'twilio-api-key', description: 'Twilio API key', severity: 'high', confidence: 'medium', keywords: ['sk'], re: /\b(SK[0-9a-fA-F]{32})\b/, near: { re: /twilio/i, window: 3 }, src: 'GL' },
    { id: 'sendgrid-api-key', description: 'SendGrid API key', severity: 'high', confidence: 'high', keywords: ['sg.'], re: re(String.raw`\b(SG\.[a-zA-Z0-9=_\-.]{66})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'mailgun-key', description: 'Mailgun API key', severity: 'high', confidence: 'medium', keywords: ['mailgun'], re: ctx('mailgun', 'key-[a-f0-9]{32}'), src: 'GL' },
    { id: 'mailchimp-key', description: 'Mailchimp API key', severity: 'high', confidence: 'medium', keywords: ['mailchimp'], re: ctx(String.raw`MailchimpSDK\.initialize|mailchimp`, String.raw`[a-f0-9]{32}-us\d\d`), src: 'GL' },
    { id: 'shopify-token', description: 'Shopify access token or shared secret', severity: 'critical', confidence: 'high', keywords: ['shpat_', 'shpca_', 'shppa_', 'shpss_'], re: /(shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32})/, mask: 'prefix', src: 'GL' },
    { id: 'okta-token', description: 'Okta API token', severity: 'high', confidence: 'medium', keywords: ['okta'], re: ctx('okta', String.raw`00[\w=-]{40}`), src: 'GL' },
    { id: 'datadog-key', description: 'Datadog API/app key', severity: 'high', confidence: 'medium', keywords: ['datadog'], re: ctx('datadog', '[a-z0-9]{32}|[A-Za-z0-9-]{40}'), src: 'BL' },
    { id: 'pagerduty-key', description: 'PagerDuty API key', severity: 'high', confidence: 'medium', keywords: ['pagerduty'], re: ctx('pagerduty', String.raw`u\+[A-Za-z0-9_+-]{18}`), src: 'BL' },
    { id: 'new-relic-key', description: 'New Relic user API key', severity: 'high', confidence: 'medium', keywords: ['nrak-'], re: ctx('new-relic|newrelic|new_relic', 'NRAK-[a-z0-9]{27}'), src: 'GL' },
    { id: 'sentry-token', description: 'Sentry auth token (user or org)', severity: 'high', confidence: 'high', keywords: ['sntryu_', 'sntrys_'], re: re(String.raw`\b(sntryu_[a-f0-9]{64}|sntrys_eyJpYXQiO[a-zA-Z0-9+/]{10,200}(?:LCJyZWdpb25fdXJs|InJlZ2lvbl91cmwi|cmVnaW9uX3VybCI6)[a-zA-Z0-9+/]{10,200}={0,2}_[a-zA-Z0-9+/]{43})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'postman-api-key', description: 'Postman API key', severity: 'high', confidence: 'high', keywords: ['pmak-'], re: /\b(PMAK-[a-fA-F0-9]{24}-[a-fA-F0-9]{34})/, mask: 'prefix', src: 'GL' },
    { id: 'linear-api-key', description: 'Linear API key', severity: 'high', confidence: 'high', keywords: ['lin_api_'], re: /\b(lin_api_[a-zA-Z0-9]{40})/, mask: 'prefix', src: 'GL' },
    { id: 'notion-token', description: 'Notion integration token', severity: 'high', confidence: 'high', keywords: ['ntn_'], re: /\b(ntn_[0-9]{11}[A-Za-z0-9]{35})/, mask: 'prefix', src: 'GL' },
    { id: 'grafana-token', description: 'Grafana service-account / cloud / API token', severity: 'high', confidence: 'high', keywords: ['glsa_', 'glc_', 'eyjrijoi'], re: /\b(glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}|glc_[A-Za-z0-9+/]{32,400}={0,3}|eyJrIjoi[A-Za-z0-9]{70,400}={0,3})/, mask: 'prefix', src: 'GL' },
    { id: 'supabase-secret', description: 'Supabase secret / personal access token', severity: 'critical', confidence: 'high', keywords: ['sbp_', 'sb_secret_'], re: /\b(sbp_[a-z0-9_-]{40}|sb_secret_[A-Za-z0-9_-]{31})/, mask: 'prefix', src: 'BL' },
    { id: 'vercel-token', description: 'Vercel token', severity: 'high', confidence: 'high', keywords: ['vcp_'], re: /\b(vcp_[A-Za-z0-9_-]{56})/, mask: 'prefix', src: 'BL' },

    // ---- AI providers ----------------------------------------------------------------------------------
    { id: 'openai-api-key', description: 'OpenAI API key', severity: 'high', confidence: 'high', keywords: ['t3blbkfj'], re: re(String.raw`\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'anthropic-api-key', description: 'Anthropic API key', severity: 'high', confidence: 'high', keywords: ['sk-ant-api03-'], re: re(String.raw`\b(sk-ant-api03-[a-zA-Z0-9_-]{93}AA)${END}`), mask: 'prefix', src: 'GL' },
    { id: 'anthropic-admin-key', description: 'Anthropic admin key', severity: 'critical', confidence: 'high', keywords: ['sk-ant-admin01-'], re: re(String.raw`\b(sk-ant-admin01-[a-zA-Z0-9_-]{93}AA)${END}`), mask: 'prefix', src: 'GL' },
    { id: 'anthropic-oauth-token', description: 'Anthropic OAuth token', severity: 'high', confidence: 'high', keywords: ['sk-ant-oat01-', 'sk-ant-ort01-'], re: /\b(sk-ant-o(?:at|rt)01-[a-zA-Z0-9_-]{80,})/, mask: 'prefix', src: 'BL' },
    { id: 'huggingface-token', description: 'Hugging Face token', severity: 'high', confidence: 'high', keywords: ['hf_', 'api_org_'], re: re(String.raw`\b((?:hf_|api_org_)[a-zA-Z]{34})${END}`), mask: 'prefix', src: 'GL' },
    { id: 'cohere-key', description: 'Cohere API key', severity: 'high', confidence: 'medium', keywords: ['cohere', 'co_api_key'], re: ctx('cohere|CO_API_KEY', '[a-zA-Z0-9]{40}'), src: 'GL' },
    { id: 'ai-provider-key', description: 'AI provider key (Perplexity, Groq, xAI, OpenRouter, Replicate, LangSmith, NVIDIA, Together)', severity: 'high', confidence: 'high', keywords: ['pplx-', 'gsk_', 'xai-', 'sk-or-v1-', 'r8_', 'lsv2_', 'nvapi-', 'tgp_v1_'], re: /\b(pplx-[a-zA-Z0-9]{48}|gsk_[A-Za-z0-9]{52}|xai-[A-Za-z0-9_-]{70,120}|sk-or-v1-[0-9a-fA-F]{64}|r8_[A-Za-z0-9]{37}|lsv2_(?:pt|sk)_[0-9a-fA-F]{32}_[0-9a-fA-F]{10}|nvapi-[A-Za-z0-9_-]{60,70}|tgp_v1_[A-Za-z0-9_-]{43})/, mask: 'prefix', src: 'GL/BL' },
    { id: 'ai-provider-key-context', description: 'AI provider key by context (DeepSeek, Mistral, ElevenLabs, Weights & Biases)', severity: 'high', confidence: 'medium', keywords: ['deepseek', 'mistral', 'elevenlabs', 'wandb', 'weightsandbiases'], re: ctx('deepseek|mistral|elevenlabs|wandb|weightsandbiases', 'sk-[a-f0-9]{32}|sk_[0-9a-f]{48}|[a-f0-9]{40}|[A-Za-z0-9]{32}'), src: 'BL' },

    // ---- keys, tokens, credentials in general --------------------------------------------------------
    { id: 'private-key', description: 'Private key (PEM)', severity: 'critical', confidence: 'high', keywords: ['-----begin'], re: /(-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----)/i, validate: 'pem', mask: 'pem', src: 'GL' },
    { id: 'putty-or-ssh2-key', description: 'PuTTY / SSH2 private key', severity: 'critical', confidence: 'high', keywords: ['putty-user-key-file', 'begin ssh2 encrypted private key'], re: /(PuTTY-User-Key-File-[23]|BEGIN SSH2 ENCRYPTED PRIVATE KEY)/, mask: 'pem', config: true, src: 'GL' },
    { id: 'jwt', description: 'JSON Web Token', severity: 'medium', confidence: 'high', keywords: ['eyj'], re: re(String.raw`\b(ey[a-zA-Z0-9]{17,}\.ey[a-zA-Z0-9/\\_-]{17,}\.(?:[a-zA-Z0-9/\\_-]{10,}={0,2})?)${END}`), validate: 'jwt', mask: 'jwt', src: 'GL' },
    { id: 'credential-in-uri', description: 'Password in a connection URI', severity: 'high', confidence: 'high', keywords: ['://'], re: /\b(?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|ldaps?|smtps?|ftps?|ssh):\/\/[^:/@\s'"\x60]{0,128}:([^/@\s'"\x60]{1,256})@(?:\[[0-9a-f:.%]+\]|[a-z0-9][a-z0-9._-]{0,252})/i, allow: [/^(?:pass(?:word)?|secret|changeme|x+|\*+|<[^>]*>|\$\{[^}]*\}|%[^%]*%|\{\{[^}]*\}\})$/i], lowIf: /@(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|example\.|db[:/]|postgres[:/]|mysql[:/]|redis[:/])/i, mask: 'uri', lockfiles: true, src: 'BL' },
    { id: 'connection-string-password', description: 'Password in a connection string', severity: 'high', confidence: 'medium', keywords: ['password=', 'pwd='], re: /(?:server|host|data source|dsn)\s*=[^;\r\n]{1,128};(?:[^;\r\n]{0,200};)*?\s*(?:password|pwd)\s*=\s*['"]?([^;'"\r\n]{4,128})/i, src: 'OWN' },
    { id: 'http-basic-auth', description: 'HTTP Basic credentials in an Authorization header', severity: 'high', confidence: 'medium', keywords: ['authorization'], re: /\bAuthorization["']?\s*[:=]\s*["']?Basic\s+([A-Za-z0-9+/]{8,}={0,2})/i, src: 'OWN' },
    { id: 'http-bearer-token', description: 'Bearer token in an Authorization header', severity: 'medium', confidence: 'medium', keywords: ['authorization'], re: /\bAuthorization["']?\s*[:=]\s*["']?Bearer\s+([A-Za-z0-9._~+/-]{20,}=*)/i, src: 'OWN' },
    { id: 'curl-credentials', description: 'Credentials passed to curl', severity: 'high', confidence: 'medium', keywords: ['curl'], re: /\bcurl\b.*?(?:(?:-H|--header)\s*['"]?(?:Authorization|X-API-Key|Api-Key)\s*:\s*(?:Bearer\s+|Basic\s+)?|(?:-u|--user)\s+['"]?[^:'"\s]+:)([^'"\s@]{8,})/i, src: 'OWN' },
    { id: 'env-fallback-literal', description: 'Secret env var with a hardcoded fallback', severity: 'high', confidence: 'high', keywords: ['process.env', 'import.meta.env'], re: /(?:process\.env|import\.meta\.env)\.[A-Z0-9_]*(?:SECRET|TOKEN|KEY|PASSWORD|PASS|PWD|CREDENTIAL)[A-Z0-9_]*\s*(?:\|\||\?\?)\s*['"\x60]([^'"\x60]{6,})['"\x60]/, src: 'OWN' },
    { id: 'public-prefix-secret', description: 'Secret-named variable with a public (bundled) prefix', severity: 'high', confidence: 'medium', keywords: ['vite_', 'storybook_', 'next_public_', 'react_app_', 'expo_public_', 'nuxt_public_', 'gatsby_', 'vue_app_', 'public_'], re: /^\s*(?:export\s+)?(?:VITE|STORYBOOK|NEXT_PUBLIC|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|PUBLIC|GATSBY|VUE_APP)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|PASSWD|PWD|TOKEN|API_?KEY|ACCESS_?KEY|CLIENT_?SECRET|SERVICE_?ROLE|ADMIN|CREDENTIAL|DATABASE|DB_|CONN)[A-Z0-9_]*\s*[=:]\s*(\S+)/m, src: 'OWN' },
    { id: 'weak-session-secret', description: 'Default or weak session secret', severity: 'medium', confidence: 'high', keywords: ['secret'], re: /\bsecret\s*:\s*['"]((?:keyboard cat|secret|changeme|default|s3cr3t|mysecret|supersecret))['"]/i, config: true, src: 'OWN' },
    { id: 'generic-api-key', description: 'Generic secret assignment (high entropy)', severity: 'medium', confidence: 'low', keywords: ['access', 'api', 'auth', 'key', 'credential', 'creds', 'passwd', 'password', 'secret', 'token'], re: re(String.raw`[\w.-]{0,50}?(?:access|auth|[Aa]pi|API|credential|creds|key|passw(?:or)?d|secret|token)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([\w.=-]{10,150}|[a-z0-9][a-z0-9+/]{11,}={0,3})${END}`, 'i'), entropy: 'auto', allow: [/^[a-zA-Z_.-]+$/], wordy: true, scope: 'tree', src: 'GL' },
    { id: 'generic-password', description: 'Hardcoded password', severity: 'low', confidence: 'low', keywords: ['passw', 'pwd', 'psw'], re: /(?:passw(?:or)?d|pwd|psw)[\w.-]{0,20}["']?\s*(?:=|:|=>|:=)\s*["'\x60]([^"'\x60\s]{6,64})["'\x60]/i, wordy: true, scope: 'tree', src: 'OWN' },

    // ---- risky constructs (not values) ----------------------------------------------------------------
    { id: 'bundler-inlines-all-env', description: 'Bundler config that can inline every environment variable into the public bundle', severity: 'critical', confidence: 'medium', keywords: ['loadenv', 'envprefix', 'define'], re: /(loadEnv\([^)]*,\s*(?:''|"")\s*\)|envPrefix\s*:\s*(?:''|""|\[[^\]]*(?:''|"")[^\]]*\])|define\s*:\s*\{[^}]*\bprocess\.env\b)/, config: true, mask: 'config', src: 'OWN' },
    { id: 'runtime-env-injection', description: 'Server writes the whole environment into the page', severity: 'critical', confidence: 'medium', keywords: ['process.env', 'window.'], re: /(JSON\.stringify\(\s*process\.env\s*\)|window\.(?:__ENV__|_env_|ENV|env|__RUNTIME_CONFIG__)\s*=)/, config: true, mask: 'config', src: 'OWN' },
    { id: 'ci-secret-to-public-var', description: 'CI secret mapped to a public-bundle variable', severity: 'high', confidence: 'high', keywords: ['secrets.'], re: /\b((?:VITE|STORYBOOK|NEXT_PUBLIC|REACT_APP|EXPO_PUBLIC)_[A-Z0-9_]+\s*:\s*\$\{\{\s*secrets\.[A-Za-z0-9_]+)/i, config: true, mask: 'config', src: 'OWN' },
    { id: 'ci-secret-echo', description: 'CI step that may print a secret', severity: 'medium', confidence: 'low', keywords: ['secrets.', 'actions_step_debug', 'actions_runner_debug'], re: /(\b(?:echo|printf|cat|tee)\b[^\n]*\$\{\{\s*secrets\.|ACTIONS_(?:STEP|RUNNER)_DEBUG\s*:\s*['"]?true)/i, config: true, mask: 'config', src: 'OWN' },
    { id: 'dockerfile-secret-arg-env', description: 'Secret-named ARG/ENV in a Dockerfile (values persist in image metadata)', severity: 'high', confidence: 'medium', keywords: ['arg', 'env'], re: /^\s*((?:ARG|ENV)\s+[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?|AUTH)[A-Za-z0-9_]*\b.*)$/im, paths: /(^|\/)(?:[^/]*\.)?(?:Dockerfile|Containerfile)(?:\.[^/]*)?$/i, config: true, mask: 'config', src: 'OWN' },
  ],

  // gitleaks' global allowlist (adapted) + placeholder words (Kingfisher, TruffleHog-style
  // substrings written out by hand, detect-secrets' heuristics). Applied to the captured secret.
  allowlist: {
    regexes: [
      /^(?:true|false|null|undefined|none)$/i,
      /^(?:a+|b+|c+|d+|e+|f+|g+|h+|i+|j+|k+|l+|m+|n+|o+|p+|q+|r+|s+|t+|u+|v+|w+|x+|y+|z+|\*+|\.+|0+|1+|9+)$/i,
      /^\$(?:\d+|\{\d+\})$/,
      /^\$(?:[A-Z_]+|[a-z_]+)$/,
      /^\$\{(?:[A-Za-z0-9_]+)(?::-[^}]*)?\}$/,
      /^\{\{[ \t]*[\w ().|-]+[ \t]*\}\}$/,
      /^\$\{\{[ \t]*(?:(?:env|github|secrets|vars|inputs|steps|needs|matrix)(?:\.[A-Za-z][\w-]*)+[\w "'&./=|-]*)[ \t]*\}\}$/,
      /^%(?:[A-Z_]+|[a-z_]+)%$/,
      /^%[+\-# 0]?[bcdeEfFgGoOpqstTUvxX]$/,
      /^\{\d{0,2}\}$/,
      /^@(?:[A-Z_]+|[a-z_]+)@$/,
      /^\/Users\/[a-z0-9]+\/[\w .\-/]+$/i,
      /^\/(?:bin|etc|home|opt|tmp|usr|var)\/[\w ./-]+$/,
      /^<[^<>]{1,60}>$/,
      /^(?:process\.env|import\.meta\.env)\.\w+$/,
      // An environment-variable NAME (optionally as key=NAME), not a value: NPM_AUTH_TOKEN, env=NPM_TOKEN.
      /^(?:[a-z_.-]+=)?[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/,
    ],
    stopwords: ['${', '$(', '#{', '{{', '$env:', 'redacted', 'masked', 'filtered', '****', 'xxxx', 'placeholder', 'your_password', 'yourpassword', 'your-password', 'your_token', 'your-token', 'yourtoken', 'your_key', 'your-key', 'your_api_key', 'insert_password', 'insert_token', 'insert_key', 'replace_password', 'replace_with', 'replace-with', 'changeme', 'change_me', 'change-me', 'replaceme', 'replace_me', 'example', 'aaaaaa', 'abcde', '00000', 'sample', 'dummy', 'notasecret', 'not-a-secret', 'fake'],
    sequences: ['0123456789', '1234567890', 'abcdefghij', 'bcdefghijk', 'qwertyuiop', 'asdfghjkl'],
  },

  // Files whose very presence in git is a finding (the content may be binary or keyed).
  sensitivePaths: /(^|\/)(\.env(\.[A-Za-z0-9_.-]+)?|\.npmrc|\.yarnrc\.yml|\.pypirc|_?\.?netrc|\.git-credentials|\.dockercfg|\.docker\/config\.json|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json|\.csv)?|application_default_credentials\.json|[^/]*service[-_]?account[^/]*\.json|[^/]*firebase-adminsdk[^/]*\.json|kubeconfig|\.kube\/config|[^/]*\.(pem|key|p12|pfx|jks|keystore|ppk|asc|gpg|kdbx|ovpn|tfstate|tfstate\.backup|tfvars|har|sqlite3?|publishsettings|pubxml\.user)|[^/]*\.postman_(collection|environment)\.json|secrets?\.(ya?ml|json|toml|env)|storage[-_]?state[^/]*\.json|\.auth\/[^/]+\.json|local\.settings\.json|\.?mcp\.json|claude_desktop_config\.json|settings\.local\.json|trace\.zip)$/i,
  // Expected templates: their values are checked, their names are not findings.
  templatePaths: /(^|\/)(\.env|[^/]*\.env)(\.[\w-]+)*\.(example|sample|template|dist|defaults)$|(^|\/)[^/]*\.example(\.[\w-]+)?$/i,
}
