"""Chromium regressions. Only the loopback Pages server receives network traffic."""
import re
import sys
import traceback
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import Error, expect, sync_playwright

BASE = sys.argv[1]
PATH = "/revendedores/"
GCLID = "SYNTHETIC_gclid-1"
STORAGE = "b2b-attribution-v1"
API = "**/api/b2b/attribution"
REF = re.compile(r"B2B-[A-F0-9]{32}")
SOURCES = {
    "header", "hero", "produtos", "letras", "pronta-entrega", "revendedores",
    "como-funciona", "final", "footer", "mobile-sticky",
}


def setup(browser, **options):
    context = browser.new_context(**options)
    destinations = []

    def isolate(route):
        request = route.request
        if request.url.startswith(BASE + "/"):
            route.continue_()
        elif urlsplit(request.url).hostname == "wa.me":
            destinations.append((request.url, request.headers.get("referer")))
            route.fulfill(status=200, content_type="text/html; charset=utf-8", body="<p>WhatsApp sintético</p>")
        else:
            route.abort()

    context.route("**/*", isolate)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    return context, page, destinations, errors


def visit(page, query=None, consent=False):
    suffix = "?" + urlencode(query) if query else ""
    assert page.goto(BASE + PATH + suffix).status == 200
    page.wait_for_function("typeof window.setB2BAttributionConsent === 'function'")
    if consent:
        page.evaluate("window.setB2BAttributionConsent(true)")


def events(page, name):
    return page.evaluate(
        """name => window.dataLayer.filter(e => e[0] === 'event' && e[1] === name).map(e => e[2])""",
        name,
    )


def popup_click(page, destination_log, link, trigger=None, tracked=False):
    original = link.get_attribute("href")
    link.scroll_into_view_if_needed()
    with page.expect_popup() as popup_info:
        if trigger:
            trigger()
        else:
            link.click()
    popup = popup_info.value
    popup.wait_for_url("https://wa.me/**", wait_until="load")
    expect(popup.locator("p")).to_have_text("WhatsApp sintético")
    actual, referrer = destination_log[-1]
    assert GCLID not in actual and GCLID not in (referrer or "")
    assert popup.evaluate("window.opener === null")
    if tracked:
        assert urlsplit(actual).path == urlsplit(original).path
        original_text = parse_qs(urlsplit(original).query)["text"][0]
        text = parse_qs(urlsplit(actual).query)["text"][0]
        assert text.startswith(original_text + "\n\nReferência: ")
        assert REF.fullmatch(text.removeprefix(original_text + "\n\nReferência: "))
    else:
        assert actual == original, (actual, original)
    popup.close()


def real_persistence(browser, mobile):
    context, page, destinations, errors = setup(
        browser, viewport={"width": 390 if mobile else 1366, "height": 844},
        is_mobile=mobile, has_touch=mobile,
    )
    captured = []
    page.on("request", lambda request: captured.append(request) if request.url.endswith("/attribution") else None)
    visit(page, {"gclid": GCLID, "utm_campaign": "Ação A+B & 50%", "utm_source": "sintetico",
                 "utm_term": "ignorar\ncontrole", "outro": "ignorar"}, True)
    sources = page.locator("a[data-cta]").evaluate_all("(links) => links.map(link => link.dataset.cta)")
    assert len(sources) == 10 and set(sources) == SOURCES
    source = "mobile-sticky" if mobile else "hero"
    link = page.locator(f'a[data-cta="{source}"]')

    def activate():
        if mobile:
            page.evaluate("window.scrollTo(0, document.querySelector('#inicio').offsetHeight + 300)")
            expect(link).to_have_class(re.compile(r"is-visible"))
            link.tap()
        else:
            link.focus()
            page.keyboard.press("Enter")

    popup_click(page, destinations, link, activate, tracked=True)
    assert len(captured) == 1
    expected = {"gclid": GCLID, "landing_page": PATH, "cta_source": source,
                "utm_campaign": "Ação A+B & 50%", "utm_source": "sintetico"}
    assert captured[0].post_data_json == expected
    assert "gclid" not in captured[0].headers.get("referer", "")
    [click] = events(page, "whatsapp_click")
    assert click["cta_origin"] == source
    assert set(click) == {"landing_page", "cta_origin", "cta_text", "page_path"}

    visit(page, consent=True)
    popup_click(page, destinations, link, activate, tracked=True)
    assert len(captured) == 2 and captured[1].post_data_json == expected
    page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    page.wait_for_function("""window.dataLayer.filter(e => e[1] === 'scroll_depth').length === 4""")
    page.evaluate("window.scrollTo(0, 0)")
    page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    assert [event["scroll_percent"] for event in events(page, "scroll_depth")] == ["25", "50", "75", "90"]
    assert not errors, errors
    context.close()
    print(f"Chromium {'mobile/toque' if mobile else 'desktop/teclado'}: D1, nova aba, sessão e GA4")


def fallbacks(browser):
    context, page, destinations, errors = setup(browser)
    link = page.locator('a[data-cta="hero"]')
    requests = []
    page.on("request", lambda request: requests.append(request) if request.url.endswith("/attribution") else None)

    for params, consent in [({"gclid": GCLID}, False), ({}, True), ({"gclid": "inválido!"}, True)]:
        visit(page, params, consent)
        popup_click(page, destinations, link)
        assert len(events(page, "whatsapp_click")) == 1
        assert page.evaluate(f"sessionStorage.getItem('{STORAGE}')") is None
    assert not requests

    visit(page, {"gclid": GCLID}, True)
    page.evaluate("window.setB2BAttributionConsent(false)")
    popup_click(page, destinations, link)
    assert not requests
    assert page.evaluate(f"sessionStorage.getItem('{STORAGE}')") is None

    visit(page, {"gclid": GCLID}, True)
    page.evaluate(f"""key => {{
      const saved = JSON.parse(sessionStorage.getItem(key));
      saved.capturedAt = Date.now() - 31 * 60 * 1000;
      sessionStorage.setItem(key, JSON.stringify(saved));
    }}""", STORAGE)
    visit(page, consent=True)
    popup_click(page, destinations, link)
    assert not requests

    for status in [503, 429, 201]:
        context.route(API, lambda route: route.fulfill(status=status, json={"reference_code": "invalido"}))
        visit(page, {"gclid": GCLID}, True)
        popup_click(page, destinations, link)
        assert len(events(page, "whatsapp_click")) == 1
        context.unroute(API)

    held_routes = []
    context.route(API, lambda route: held_routes.append(route))
    visit(page, {"gclid": GCLID}, True)
    first_request = len(requests)
    first_destination = len(destinations)
    # Uma segunda ativação do mesmo CTA enquanto o primeiro POST está pendente.
    link.evaluate("(link) => link.addEventListener('click', () => link.click(), { once: true })")
    popup_click(page, destinations, link)
    assert len(requests) == first_request + 1
    assert len(destinations) == first_destination + 1
    duplicate_events = len(events(page, "whatsapp_click"))
    assert len(held_routes) == 1
    try:
        held_routes[0].abort()
    except Error:
        # O AbortController pode já ter encerrado a requisição.
        pass
    context.unroute(API)
    assert duplicate_events == 1, f"GA4: {duplicate_events} eventos para um acionamento aceito"

    visit(page, {"gclid": GCLID}, True)
    page.evaluate("window.open = () => null")
    first_request = len(requests)
    popup_click(page, destinations, link)
    assert len(requests) == first_request
    assert not errors, errors
    context.close()
    print("Chromium: fallback sem consentimento, gclid ausente/inválido, revogação, expiração, falha, timeout, duplicidade e popup bloqueado")


def session_age(browser):
    context, page, destinations, errors = setup(browser)
    page.clock.install()
    query = {"gclid": GCLID, "utm_campaign": "sintetico", "view": "catalogo"}
    visit(page, query, True)
    key = STORAGE
    original = page.evaluate("key => JSON.parse(sessionStorage.getItem(key))", key)
    assert original and original["fields"]["gclid"] == GCLID
    page.clock.fast_forward(10 * 60 * 1000)
    page.reload()
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => JSON.parse(sessionStorage.getItem(key))", key) == original, (
        "Recarregar a mesma entrada renovou a atribuição"
    )
    visit(page, query, True)
    assert page.evaluate("key => JSON.parse(sessionStorage.getItem(key))", key) == original
    page.clock.fast_forward(20 * 60 * 1000)
    assert page.evaluate("key => sessionStorage.getItem(key)", key) is None
    assert parse_qs(urlsplit(page.url).query) == {"view": ["catalogo"]}
    page.reload()
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", key) is None
    popup_click(page, destinations, page.locator('a[data-cta="hero"]'))

    visit(page, {"gclid": GCLID}, True)
    page.goto(BASE + "/produtos-para-tumulos/")
    assert page.evaluate("key => sessionStorage.getItem(key)", key)
    page.clock.fast_forward(30 * 60 * 1000)
    visit(page)
    assert page.evaluate("key => sessionStorage.getItem(key)", key) is None
    assert not errors, errors
    context.close()
    print("Chromium: expiração sem renovação, limpeza automática e fallback pós-reload")


def consent_navigation(browser):
    context, page, destinations, errors = setup(browser)
    visit(page, {"gclid": GCLID}, True)
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE)
    page.goto(BASE + "/produtos-para-tumulos/")
    visit(page)
    popup_click(page, destinations, page.locator('a[data-cta="hero"]'))
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE)
    page.evaluate("""() => {
      window.fetch = (_, options) => new Promise(resolve => {
        window.pendingSignal = options.signal;
        window.finishSyntheticPost = resolve;
      });
      const link = document.querySelector('a[data-cta="hero"]');
      link.addEventListener("click", () => {
        window.setB2BAttributionConsent(false);
        window.finishSyntheticPost(new Response(JSON.stringify({
          reference_code: "B2B-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        }), {status: 201}));
      }, {once: true});
    }""")
    popup_click(page, destinations, page.locator('a[data-cta="hero"]'))
    assert page.evaluate("window.pendingSignal.aborted")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE) is None
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE) is None

    visit(page, {"gclid": GCLID}, True)
    page.evaluate("window.setB2BAttributionConsent(false)")
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE) is None, (
        "A URL restaurou o GCLID apagado após revogação"
    )
    page.goto(BASE + "/")
    page.go_back()
    page.wait_for_function("typeof window.setB2BAttributionConsent === 'function'")
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE) is None
    visit(page, {"gclid": GCLID}, True)
    # Simule o ciclo da página em cache e a limpeza da sessão pelo CMP em outra página.
    page.evaluate("""key => {
      dispatchEvent(new PageTransitionEvent("pagehide", {persisted: true}));
      sessionStorage.removeItem(key);
      dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
    }""", STORAGE)
    popup_click(page, destinations, page.locator('a[data-cta="hero"]'))
    page.evaluate("window.setB2BAttributionConsent(true)")
    assert page.evaluate("key => sessionStorage.getItem(key)", STORAGE) is None
    assert not errors, errors
    context.close()
    print("Chromium: navegação B2C/raiz, renovação explícita de consentimento e revogação durante POST")


def regressions(browser):
    context, page, destinations, errors = setup(browser)
    for path in (PATH, "/produtos-para-tumulos/"):
        page.goto(BASE + path)
        faq = page.locator(".faq-question").first
        expect(faq).to_have_attribute("aria-expanded", "false")
        faq.click()
        expect(faq).to_have_attribute("aria-expanded", "true")
        faq.click()
        expect(faq).to_have_attribute("aria-expanded", "false")
    link = page.locator('a[data-cta="hero"]')
    popup_click(page, destinations, link)
    assert len(events(page, "whatsapp_click")) == 1
    assert page.evaluate("typeof window.setB2BAttributionConsent") == "undefined"

    page.goto(BASE + "/")
    expect(page.locator("#loading")).to_be_hidden()
    expect(page.locator("#book img").first).to_be_visible()
    counter = page.locator("#counter")
    initial = counter.inner_text()
    assert initial.strip()
    page.locator("#nextBtn").click()
    expect(counter).not_to_have_text(initial)
    page.locator("#prevBtn").click()
    expect(counter).to_have_text(initial)
    assert not errors, errors
    context.close()
    print("Chromium: regressões B2B/B2C (FAQ, CTA B2C e GA4) e catálogo raiz")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path="/usr/bin/chromium")
    real_persistence(browser, mobile=False)
    real_persistence(browser, mobile=True)
    failures = []
    for check in (fallbacks, session_age, consent_navigation, regressions):
        try:
            check(browser)
        except AssertionError:
            failures.append(traceback.format_exc())
    assert not failures, "\n".join(failures)
