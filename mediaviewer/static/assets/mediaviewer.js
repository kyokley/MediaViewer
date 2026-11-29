const passkey_client = new Passwordless.Client({
  apiKey: "mediaviewer:public:8cd7916568ca470cb0738f8ce8d20f18",
});

var csrf_token;
var didScroll;
var lastScrollTop = 0;
var delta = 10;
var viewedCheckboxColumn = 3;
window.__mediaViewerPageEpoch = window.__mediaViewerPageEpoch || 0;

var alertMessageHandlers = new WeakMap();
var closedAlertMessages = new WeakSet();

function bindAlertMessage($) {
  document.querySelectorAll(".alert").forEach(function (alert) {
    var previous = alertMessageHandlers.get(alert);
    if (previous) alert.removeEventListener("closed.bs.alert", previous);
    var handler = function () {
      if (closedAlertMessages.has(alert)) return;
      closedAlertMessages.add(alert);
      $.ajax({
        url: "/mediaviewer/ajaxclosemessage/",
        type: "POST",
        dataType: "json",
        data: {
          messageid: alert.id,
          csrfmiddlewaretoken: csrf_token,
        },
        success: function (json) {},
        error: function (xhr, errmsg, err) {},
      });
    };
    alertMessageHandlers.set(alert, handler);
    alert.addEventListener("closed.bs.alert", handler);
  });
}

function preparePage($) {
  bindAlertMessage($);
  $("#recent-carousel:not(.slick-initialized)").slick({
    adaptiveHeight: false,
    arrows: true,
    autoplay: true,
    autoplaySpeed: 2000,
    centerMode: true,
    infinite: true,
    pauseOnFocus: false,
    pauseOnHover: false,
    speed: 600,
    swipeToSlide: true,
    variableWidth: true,
    waitForAnimate: false,
  });
}

function setHomeFormSubmit($) {
  $("form").submit(function () {
    var username = document.getElementById("username");
    var usernameTextbox = document.getElementById("username-textbox");
    username.value = usernameTextbox.value;

    var password = document.getElementById("password");
    var passwordTextbox = document.getElementById("password-textbox");
    password.value = passwordTextbox.value;
  });
}

function configureTooltips($, root) {
  if (window.MediaViewerUI) {
    window.MediaViewerUI.configurePopovers(root || document);
  }
}

function ajaxMovieCheckBox(file_ids, is_detail_page) {
  var update_payload = {
    csrfmiddlewaretoken: csrf_token,
    movies: {},
  };

  file_ids.forEach((val) => {
    var box = document.getElementsByName(val)[0];
    if (!box || box.disabled) return;
    var checked = box.checked;
    update_payload["movies"][val] = checked;
  });

  _ajaxCheckBox(update_payload, "movie", is_detail_page);
}

function ajaxTVCheckBox(file_ids, is_detail_page) {
  var update_payload = {
    csrfmiddlewaretoken: csrf_token,
    media_files: {},
  };

  file_ids.forEach((val) => {
    var box = document.getElementsByName(val)[0];
    if (!box || box.disabled) return;
    var checked = box.checked;
    update_payload["media_files"][val] = checked;
  });

  _ajaxCheckBox(update_payload, "media_file", is_detail_page);
}

function _ajaxCheckBox(update_payload, movie_or_media_file, is_detail_page) {
  var group = movie_or_media_file === "movie" ? "movies" : "media_files";
  var desiredStates = update_payload[group] || {};
  if (Object.keys(desiredStates).length === 0) return;

  var table = window.MediaViewerTable;
  var handled = Boolean(
    table && typeof table.updateViewed === "function" &&
      table.updateViewed(group, desiredStates, "pending"),
  );
  if (!handled) setViewedFallbackDisabled(desiredStates, true);

  jQuery.ajax({
    url: "/mediaviewer/ajaxviewed/",
    type: "POST",
    contentType: "application/json",
    processData: false,
    data: JSON.stringify(update_payload),
    success: function (json) {
      if (json.errmsg !== "") {
        if (handled) table.updateViewed(group, desiredStates, "failed");
        else setViewedFallbackDisabled(desiredStates, false);
        alert(json.errmsg);
      } else {
        var res_data = json.data[group];
        var confirmedStates = {};

        for (let file_id in res_data) {
          confirmedStates[file_id] = Boolean(res_data[file_id]);
        }

        if (handled) {
          table.updateViewed(group, confirmedStates, "saved");
          return;
        }
        setViewedFallbackDisabled(confirmedStates, false);

        var selectors = Object.keys(confirmedStates).map(function (file_id) {
          var box = document.getElementsByName(file_id)[0];
          if (box) box.checked = confirmedStates[file_id];
          return "#saved-" + file_id;
        });
        if (selectors.length === 0) return;

        var savedFields = $(selectors.join(","));

        var fadeOutLength;
        if (is_detail_page) {
          fadeOutLength = 2000;
          savedFields.html("&nbsp;Saved");
        } else {
          fadeOutLength = 500;
          savedFields.closest(".ag-row, tr").addClass("row-highlight");
        }

        savedFields.attr("style", "");

        savedFields.fadeOut(fadeOutLength, function () {
          savedFields.attr("style", "display: none;");
          if (is_detail_page) {
            savedFields.html("");
          } else {
            savedFields.closest(".ag-row, tr").removeClass("row-highlight");
          }
        });
      }
    },
    error: function (xhr, errmsg, err) {
      if (handled) table.updateViewed(group, desiredStates, "failed");
      else setViewedFallbackDisabled(desiredStates, false);
      alert(xhr.status + ": " + xhr.responseText);
    },
  });
}

function setViewedFallbackDisabled(states, disabled) {
  Object.keys(states).forEach(function (file_id) {
    var box = document.getElementsByName(file_id)[0];
    if (!box) return;
    if (disabled) box.setAttribute("disabled", "disabled");
    else box.removeAttribute("disabled");
  });
}

function openDownloadWindow(id, obj_type) {
  payload = { csrfmiddlewaretoken: csrf_token };
  if (obj_type === "movie") {
    payload["movie_id"] = id;
  } else {
    payload["mf_id"] = id;
  }

  $.ajax({
    url: "/mediaviewer/ajaxdownloadbutton/",
    type: "POST",
    dataType: "json",
    data: payload,
    success: function (json) {
      if (json.errmsg === "") {
        var win = window.open(json.downloadLink, "_self");
        win.opener = null;
        win.location = json.downloadLink;
        win.focus();
      } else {
        alert(json.errmsg);
      }
    },
    error: function (xhr, errmsg, err) {},
  });
}

function prepareAjaxWaiterStatus($, is_staffer) {
  $.ajax({
    url: "/mediaviewer/ajaxwaiterstatus/",
    type: "POST",
    dataType: "json",
    data: {
      csrfmiddlewaretoken: csrf_token,
    },
    success: function (json) {
      var statusLabel = document.getElementById("waiter-status");
      if (json.status === true) {
        statusLabel.className = "badge theme-success";
        statusLabel.innerText = "Connected";
      } else {
        statusLabel.className = "badge theme-danger";
        if (is_staffer === "false") {
          statusLabel.innerText = "Disconnected";
        } else {
          statusLabel.innerText = json.failureReason;
        }
      }
    },
    error: function (xhr, errmsg, err) {},
  });
}

function callAjaxVote(name) {
  jQuery.ajax({
    url: "/mediaviewer/ajaxvote/",
    type: "POST",
    dataType: "json",
    data: {
      requestid: name,
      csrfmiddlewaretoken: csrf_token,
    },
    success: function (json) {
      var table = window.MediaViewerTable;
      var handled = Boolean(
        table && typeof table.updateAction === "function" &&
          table.updateAction("request", name, "vote", {
            messageHtml: "Thanks for voting!",
            votes: json.numberOfVotes,
          }),
      );
      if (handled) return;
      var cell = document.getElementById("vote-" + json.requestid);
      if (cell) cell.outerHTML = "Thanks for voting!";
      var numberOfVotes = json.numberOfVotes;
      var votesCell = document.getElementById("numberOfVotes-" + json.requestid);
      if (votesCell) votesCell.innerHTML = numberOfVotes;
    },
    error: function (xhr, errmsg, err) {
      alert(xhr.status + ": " + xhr.responseText);
    },
  });
}

function callDoneButton(name) {
  $.ajax({
    url: "/mediaviewer/ajaxdone/",
    type: "POST",
    dataType: "json",
    data: {
      requestid: name,
      csrfmiddlewaretoken: csrf_token,
    },
    success: function (json) {
      if (json.errmsg === "") {
        var table = window.MediaViewerTable;
        var handled = Boolean(
          table && typeof table.updateAction === "function" &&
            table.updateAction("request", name, "done", { messageHtml: json.message }),
        );
        if (handled) return;
        var query = "done-" + json.requestid;
        var cell = document.getElementById(query);
        if (cell) cell.outerHTML = json.message;
      } else {
        alert(json.errmsg);
      }
    },
    error: function (xhr, errmsg, err) {
      alert(xhr.status + ": " + xhr.responseText);
    },
  });
}

function callGiveUpButton(name) {
  $.ajax({
    url: "/mediaviewer/ajaxgiveup/",
    type: "POST",
    dataType: "json",
    data: {
      requestid: name,
      csrfmiddlewaretoken: csrf_token,
    },
    success: function (json) {
      if (json.errmsg === "") {
        var table = window.MediaViewerTable;
        var handled = Boolean(
          table && typeof table.updateAction === "function" &&
            table.updateAction("request", name, "giveup", { messageHtml: json.message }),
        );
        if (handled) return;
        var query = "giveup-" + json.requestid;
        var cell = document.getElementById(query);
        if (cell) cell.outerHTML = json.message;
      } else {
        alert(json.errmsg);
      }
    },
    error: function (xhr, errmsg, err) {
      alert(xhr.status + ": " + xhr.responseText);
    },
  });
}

function reportButtonClick(id, type) {
  payload = { csrfmiddlewaretoken: csrf_token };

  if (type === "movie") {
    payload["movie_id"] = id;
  } else if (type === "media_file") {
    payload["mf_id"] = id;
  }

  jQuery.ajax({
    url: "/mediaviewer/ajaxreport/",
    type: "POST",
    dataType: "json",
    data: payload,
    success: function (json) {
      if (json.errmsg !== "") {
        alert(json.errmsg);
      } else {
        var entity = type === "movie" ? "movie" : "media_file";
        var table = window.MediaViewerTable;
        var handled = Boolean(
          table && typeof table.updateAction === "function" &&
            table.updateAction(entity, id, "report", { messageHtml: "Report Submitted" }),
        );
        if (handled) return;
        var cell = document.getElementsByName("report-" + json.reportid)[0];
        if (cell) cell.outerHTML = "Report Submitted";
      }
    },
    error: function (xhr, errmsg, err) {
      alert(xhr.status + ": " + xhr.responseText);
    },
  });
}

async function register_passkey() {
  let options = {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json;charset=utf-8",
      csrfmiddlewaretoken: csrf_token,
    },
  };

  create_token_path = document.location.pathname.replace(
    "user/reset",
    "create-token",
  );
  create_token_path = create_token_path.replace("user/create", "create-token");
  const fetch_resp = await fetch(create_token_path, options);
  fetch_json = await fetch_resp.json();
  if (fetch_json) {
    var register_token = fetch_json["token"];
    const { token, error } = await passkey_client.register(register_token);
    if (token) {
      window.location.href = "/mediaviewer/create-token-complete/";
    } else {
      window.location.href = "/mediaviewer/create-token-failed/";
    }
    return;
  }
}

async function bypass_passkey() {
  bypass_path = document.location.pathname.replace(
    "user/reset",
    "bypass-passkey",
  );
  bypass_path = bypass_path.replace("user/create", "bypass-passkey");
  window.location.href = bypass_path;
  return;
}

async function verify_passkey() {
  const { token, error } = await passkey_client.signinWithDiscoverable();

  const search_params = new URLSearchParams(this.document.location.search);
  const next = search_params.get("next");

  if (token) {
    new_location = "/mediaviewer/verify-token/?token=" + token;
    if (next) {
      new_location = new_location + "&next=" + next;
    }
    window.location.href = new_location;
    return;
  }

  window.location.href = "/mediaviewer/user/reset/";
}

async function change_password() {
  let options = {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json;charset=utf-8",
      csrfmiddlewaretoken: csrf_token,
    },
  };

  change_password_path = document.location.pathname.replace(
    "user/reset",
    "change-password",
  );

  var password_textbox = document.getElementById("password-textbox");
  var confirm_password_textbox = document.getElementById(
    "confirm-password-textbox",
  );

  if (password_textbox.value != confirm_password_textbox.value) {
    flash_password_error("Passwords do not match");
  } else {
    options["body"] = JSON.stringify({ password: password_textbox.value });
    const fetch_resp = await fetch(change_password_path, options);
    fetch_json = await fetch_resp.json();

    debugger;
    if (fetch_json) {
      if (fetch_json["success"]) {
        window.location.href = "/mediaviewer/create-token-complete/";
      } else {
        flash_password_error(fetch_json["error"]);
      }
    } else {
      window.location.href = "/mediaviewer/create-token-failed/";
    }
    return;
  }
}

function flash_password_error(message) {
  fadeOutLength = 5000;
  var error_div = $(document.getElementById("error-div"));

  error_div.html(message);
  error_div.attr("style", "");
  error_div.fadeOut(fadeOutLength, function () {
    error_div.attr("style", "display: none;");
    error_div.html("");
  });
}

function display_help() {
  var help_text = document.getElementById("help-text");
  var help_link = document.getElementById("help-link");

  if (help_text) {
    help_text.style = "display:block;";
    help_link.style = "display:none;";
    window.scrollTo(0, document.body.scrollHeight);
  }
}

function hasScrolled() {
  var topNavbarHeight = $("#top-navbar").outerHeight() + 20;

  var st = $(this).scrollTop();
  var diff = Math.abs(lastScrollTop - st);
  if (diff <= delta) return;

  if (st > lastScrollTop && diff > topNavbarHeight) {
    $("#top-navbar").removeClass("nav-show").addClass("nav-hide");
    $("#bottom-navbar").removeClass("nav-show").addClass("nav-hide");
    lastScrollTop = st;
  } else if (st < lastScrollTop && diff > topNavbarHeight) {
    $("#top-navbar").removeClass("nav-hide").addClass("nav-show");
    $("#bottom-navbar").removeClass("nav-hide").addClass("nav-show");
    lastScrollTop = st;
  }
}

function scrollSetup() {
  if (window.__mediaViewerScrollSetup) {
    return;
  }
  window.__mediaViewerScrollSetup = true;
  $(window).scroll(function (event) {
    didScroll = true;
  });

  setInterval(function () {
    if (didScroll) {
      hasScrolled();
      didScroll = false;
    }
  }, 250);
}
