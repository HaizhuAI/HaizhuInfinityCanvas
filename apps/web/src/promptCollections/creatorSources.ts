/** Discovery posts, separate from the authorship of any linked prompt text. */
export const CREATOR_POSTS: Readonly<Record<string, string>> = {
  zhouluobo: 'https://x.com/zhouluobo/status/2123734923924435275',
  ai_suxiaole: 'https://x.com/ai_suxiaole/status/2123476650268704792',
  chenfacai0: 'https://x.com/chenfacai0/status/2121507423898960333',
  joshesye: 'https://x.com/joshesye/status/2124053827422982254',
  ddjcxx: 'https://x.com/ddjcxx/status/2123929385371902254',
  flxrnc: 'https://x.com/flxrnc/status/2123859460233793601',
  cy160909: 'https://x.com/cy160909/status/2124089482332758211',
  wanerfu: 'https://x.com/wanerfu/status/2123948775995748434',
  i_am_oil_oil: 'https://x.com/i_am_oil_oil/status/2123969800787640684',
  dextune: 'https://x.com/dextune/status/2123967133294137546',
  liyana_coder: 'https://x.com/liyana_coder/status/2123810857113239731',
  bkdgiffug: 'https://x.com/bkdgiffug/status/2123868481783250954',
  delroy715: 'https://x.com/delroy715/status/2123754998467264624',
}

export interface PromptOrigin {
  via: string
  post: string
  section?: string
  upstream?: string
  credit?: string
  original?: string
}
