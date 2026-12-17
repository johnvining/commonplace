// Share-sheet page capture: the same stripping the web
// bookmarklet does (site/articleBookmarklet.ts), handed to the
// extension as { url, title, html } so a logged-in page can be
// saved with its rendered text. Extraction to Markdown still
// happens on the server, so scripts never survive into the reader.
var ReaderShareCapture = function() {};

ReaderShareCapture.prototype = {
    run: function(arguments_) {
        var html = "";
        try {
            var clone = document.documentElement.cloneNode(true);
            var strip = clone.querySelectorAll("script,style,link,iframe,noscript,svg,form,button,input,select,textarea");
            for (var i = 0; i < strip.length; i++) strip[i].remove();
            var walker = document.createTreeWalker(clone, 128);
            var comments = [];
            while (walker.nextNode()) comments.push(walker.currentNode);
            for (var j = 0; j < comments.length; j++) comments[j].remove();
            html = "<!doctype html>\n" + clone.outerHTML;
            if (html.length > 3500000) {
                var cands = document.querySelectorAll("article,main,[role=main]");
                var best = null;
                for (var k = 0; k < cands.length; k++) {
                    if (!best || (cands[k].textContent || "").length > (best.textContent || "").length) best = cands[k];
                }
                var metas = "";
                var metaEls = document.querySelectorAll("head meta");
                for (var m = 0; m < metaEls.length; m++) metas += metaEls[m].outerHTML;
                var title = (document.title || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
                html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>" + title + "</title>" + metas + "</head><body>" + (best ? best.outerHTML : document.body.innerHTML) + "</body></html>";
            }
        } catch (e) {
            html = "";
        }
        arguments_.completionFunction({
            "url": document.location.href,
            "title": document.title || "",
            "html": html
        });
    },

    finalize: function(arguments_) {}
};

var ExtensionPreprocessingJS = new ReaderShareCapture();
