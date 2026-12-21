function doGet_(event) {
  let environment;
  try {
    environment = getEnvironment_();
  } catch (error) {
    // Fail closed: log the detail, show the visitor nothing about the configuration.
    logError_(error);
    monitorFail_(error && error.code ? error.code : 'CONFIG_INVALID', error);
    return HtmlService.createHtmlOutput('<p>ChoreNest is not available.</p>').setTitle('ChoreNest');
  }

  const template = HtmlService.createTemplateFromFile('frontend/Index');
  template.environment = environment;
  template.appVersion = APP_VERSION;
  // A personal invitation link carries its code in ?invite=. Only a well-formed code reaches the page, which fills the form with it.
  const invite = event && event.parameter && typeof event.parameter.invite === 'string' ? event.parameter.invite.trim() : '';
  template.invite = isInvitationCodeFormat_(invite) ? invite : '';
  const output = template
    .evaluate()
    .setTitle('ChoreNest')
    // HtmlService ignores viewport meta tags in the HTML itself. viewport-fit=cover makes the safe-area insets real on
    // notched phones (the shell pads for them); resizes-content lets Chrome on Android shrink the page for the keyboard.
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content');
  return withFavicon_(output);
}

/**
 * The tab icon. Apps Script only takes an https URL for it (the page runs in a sandboxed frame, so a <link> inside it
 * does nothing), so it stays off until the Script Property FAVICON_URL names one; docs/brand/icon-512.png is the image (one opaque PNG, scaled by the browser for the tab and the Home Screen).
 * Whatever is set, an icon problem must never stop the page from loading.
 */
function withFavicon_(output) {
  const url = String(PropertiesService.getScriptProperties().getProperty('FAVICON_URL') || '').trim();
  if (!/^https:\/\/[^\s<>"']{1,2000}$/.test(url)) return output;
  try {
    output.setFaviconUrl(url);
  } catch (error) {
    logError_(error);
  }
  return output;
}

/** Template helper that inlines another frontend file. The trailing underscore keeps it out of google.script.run. */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
