/**
 * Words of a question that name no product, in English, Hindi and Malayalam, and both in English letters.
 * Leave out words that shops also use in product names, such as "long", "new" or "size".
 */
export const QUESTION_WORDS = new Set(
  `
  a an the this that these those is are was am be do does did have has had any some there it its
  i me my we us our you your u ur he she they and or of in on at to for from with by about
  want wants need needs looking look buy get give send show tell see find know like would could can will please pls plz
  what which where when how who much many price prices cost rate available stock
  hi hello hey sir madam mam bro sis thanks thank ok yes

  hai hain h kya kitna kitne kitni ka ki ke ko mujhe mujhko muje hume humko chahiye chahie chaiye milega milegi milta milti
  dikhao dikhaye dikhaiye dikha batao bataye bataiye bata bhejo dena dijiye aap aapke aapka apke pas paas koi aur mein main
  se ye yeh wo woh kaun kaunsa konsa kaunsi ji bhai bhaiya didi kar karo hota ek

  है हैं क्या कितना कितने कितनी का की के को मुझे हमें चाहिए चाहिये मिलेगा मिलेगी मिलता दिखाओ दिखाइए दिखाइये दिखा बताओ बताइए बताइये
  भेजो आप आपके आपका पास कोई और में से यह ये वह वो एक कौन कौनसा जी भाई दाम कीमत भाव

  undo undoo ondo und undu ethra etra ethraya enth entha enthu enthanu venam veno vendath vendathu venamayirunnu
  kanikku kanikkamo kanikko tharumo tharu tharamo ayakku kittumo kittuo ningal ningalude ningalde kayyil kayil enikku enik njan
  oru ith ithu ithinte ath athu eth ethu ulla aano anu aanu vila chetta chechi

  ഉണ്ടോ ഉണ്ട് എത്ര എത്രയാ എത്രയാണ് എന്ത് എന്താ എന്താണ് ഏത് ഏതാ വേണം വേണോ വേണമായിരുന്നു കാണിക്കൂ കാണിക്കുമോ കാണിക്കാമോ
  തരുമോ തരാമോ അയക്കൂ കിട്ടുമോ നിങ്ങൾ നിങ്ങളുടെ കയ്യിൽ കയ്യില് എനിക്ക് ഞാൻ ഒരു ഇത് ഇതിന്റെ അത് ഉള്ള ആണോ ആണ് വില
  `.trim().split(/\s+/)
);
