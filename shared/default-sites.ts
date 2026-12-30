import type { Site } from './types.ts'

/** Same rows as SITES in updatedsmart.sh. Copied to data/sites.json on first start. */
export const DEFAULT_SITES: Site[] = [
  {
    id: 'variantqa', domain: 'variantqa.himshang.com.np', match: '',
    backendFolder: 'WEBPOSVARIANTQA', backendService: 'WEBPOSVARIANTQA.service',
    frontendFolder: 'WEBPOSVARIANTQAFRONT',
    lbFolder: 'WEBPOSLOADONE', lbService: 'WEBPOSLOADONE.service', fixIndex: false,
  },
  {
    id: 'variantqa-account', domain: 'variantqa.himshang.com.np', match: 'account',
    backendFolder: 'WEBACCOUNTVARIANTQA', backendService: 'WEBACCOUNTVARIANTQA.service',
    frontendFolder: 'WEBACCOUNTVARIANTQAFRONT',
    lbFolder: 'WEBACCOUNTLOADONE', lbService: 'WEBACCOUNTLOADONE.service', fixIndex: true,
  },
  {
    id: 'webredirect', domain: 'webredirect.himshang.com.np', match: '',
    backendFolder: 'WEBPOSREDIRECT', backendService: 'WEBPOS-REDIRECT.service',
    frontendFolder: 'WEBPOSREDIRECTFRONT', lbFolder: '', lbService: '', fixIndex: false,
  },
  {
    id: 'webredirect-account', domain: 'webredirect.himshang.com.np', match: 'account',
    backendFolder: 'WEBACCOUNTREDIRECT', backendService: 'WEBACCOUNT-REDIRECT.service',
    frontendFolder: 'WEBACCOUNTREDIRECTFRONT', lbFolder: '', lbService: '', fixIndex: true,
  },
]
