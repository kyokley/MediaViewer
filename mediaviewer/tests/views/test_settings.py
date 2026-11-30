import mock
import pytest
from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.http import HttpRequest

from mediaviewer.models.sitegreeting import SiteGreeting
from mediaviewer.models.usersettings import UserSettings
from mediaviewer.views.settings import settings, submitnewuser, submitsettings


# TODO: Drop mock patch decorators
@mock.patch("mediaviewer.views.settings.UserSettings.new")
@mock.patch("mediaviewer.views.settings.log")
@mock.patch("mediaviewer.views.settings.render")
@mock.patch("mediaviewer.views.settings.setSiteWideContext")
class TestNewUserView:
    @pytest.fixture(autouse=True)
    def setUp(self):
        self.user = mock.create_autospec(User)
        self.user.username = "test_logged_in_user"
        self.settings = mock.create_autospec(UserSettings)
        self.settings.force_password_change = False
        self.user.settings.return_value = self.settings

        self.new_user_email = "test_new_user@user.com"

        self.request = HttpRequest()
        self.request.user = self.user
        self.request.method = "POST"
        self.request.POST = {"new_user_email": self.new_user_email}

    def test_newUserWithNonStaffer(
        self,
        mock_setSiteWideContext,
        mock_render,
        mock_log,
        mock_new,
    ):
        self.user.is_staff = False
        expected_context = {
            "successful": False,
            "active_page": "submitnewuser",
            "errMsg": "Unauthorized access attempted",
        }
        submitnewuser(self.request)
        mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )
        mock_log.error.assert_called_once_with("User is not a staffer!")
        assert not mock_new.called

    def test_newUserWithStaffer(
        self,
        mock_setSiteWideContext,
        mock_render,
        mock_log,
        mock_new,
    ):
        self.user.is_staff = True
        expected_context = {
            "successful": True,
            "active_page": "submitnewuser",
        }
        submitnewuser(self.request)
        mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )
        assert not mock_log.error.called
        mock_new.assert_called_once_with(
            self.new_user_email, self.new_user_email, can_download=True
        )

    def test_newUserRaisesValidationError(
        self,
        mock_setSiteWideContext,
        mock_render,
        mock_log,
        mock_new,
    ):
        self.user.is_staff = True
        expected_context = {
            "successful": False,
            "active_page": "submitnewuser",
            "errMsg": "This is an error message",
        }
        mock_new.side_effect = ValidationError("This is an error message")
        submitnewuser(self.request)

        mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )
        assert not mock_log.error.called
        mock_new.assert_called_once_with(
            self.new_user_email, self.new_user_email, can_download=True
        )

    def test_newUserRaisesException(
        self,
        mock_setSiteWideContext,
        mock_render,
        mock_log,
        mock_new,
    ):
        self.user.is_staff = True
        expected_context = {
            "successful": False,
            "active_page": "submitnewuser",
            "errMsg": "This is an error message",
        }
        mock_new.side_effect = Exception("This is an error message")
        submitnewuser(self.request)

        mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )
        assert not mock_log.error.called
        mock_new.assert_called_once_with(
            self.new_user_email, self.new_user_email, can_download=True
        )


class TestSettings:
    @pytest.fixture(autouse=True)
    def setUp(self, mocker):
        self.mock_latestSiteGreeting = mocker.patch(
            "mediaviewer.views.settings.SiteGreeting.latestSiteGreeting"
        )

        self.mock_setSiteWideContext = mocker.patch(
            "mediaviewer.views.settings.setSiteWideContext"
        )

        self.mock_render = mocker.patch("mediaviewer.views.settings.render")

        self.user = mock.create_autospec(User)
        self.user.username = "test_logged_in_user"
        self.settings = mock.create_autospec(UserSettings)
        self.settings.force_password_change = False
        self.user.settings.return_value = self.settings

        self.new_user_email = "test_new_user@user.com"

        self.siteGreeting = mock.MagicMock(SiteGreeting)
        self.siteGreeting.greeting = "test_greeting"
        self.siteGreeting.user = self.user

        self.mock_latestSiteGreeting.return_value = self.siteGreeting

        self.request = HttpRequest()
        self.request.user = self.user

    def test_user_has_email(self):
        expected_context = {
            "greeting": "test_greeting",
            "active_page": "settings",
            "title": "Settings",
            "binge_mode": self.settings.binge_mode,
            "jump_to_last": self.settings.jump_to_last_watched,
            "email": self.user.email,
            "display_missing_email_modal": False,
            "light_theme_option": UserSettings.LIGHT,
            "dark_theme_option": UserSettings.DARK,
            "system_theme_option": UserSettings.SYSTEM,
            "selected_theme": self.settings.theme,
        }
        expected = self.mock_render.return_value
        actual = settings(self.request)
        assert expected == actual

        self.mock_setSiteWideContext.assert_called_once_with(
            expected_context, self.request, includeMessages=False
        )

        self.mock_render.assert_called_once_with(
            self.request, "mediaviewer/settings.html", expected_context
        )

    def test_user_has_no_email(self):
        self.user.email = None

        expected_context = {
            "greeting": "test_greeting",
            "active_page": "settings",
            "title": "Settings",
            "binge_mode": self.settings.binge_mode,
            "jump_to_last": self.settings.jump_to_last_watched,
            "email": self.user.email,
            "display_missing_email_modal": True,
            "light_theme_option": UserSettings.LIGHT,
            "dark_theme_option": UserSettings.DARK,
            "system_theme_option": UserSettings.SYSTEM,
            "selected_theme": self.settings.theme,
        }
        expected = self.mock_render.return_value
        actual = settings(self.request)
        assert expected == actual

        self.mock_setSiteWideContext.assert_called_once_with(
            expected_context, self.request, includeMessages=False
        )

        self.mock_render.assert_called_once_with(
            self.request, "mediaviewer/settings.html", expected_context
        )

    def test_system_theme_is_selected(self):
        self.settings.theme = UserSettings.SYSTEM

        settings(self.request)

        context = self.mock_render.call_args.args[2]
        assert context["system_theme_option"] == UserSettings.SYSTEM
        assert context["selected_theme"] == UserSettings.SYSTEM


class TestSubmitSettings:
    @pytest.fixture(autouse=True)
    def setUp(self, mocker):
        mocker.patch("mediaviewer.views.settings.FILENAME_SORT", "test_filename_sort")

        self.mock_setSiteWideContext = mocker.patch(
            "mediaviewer.views.settings.setSiteWideContext"
        )

        self.mock_render = mocker.patch("mediaviewer.views.settings.render")

        self.user = mock.create_autospec(User)
        self.user.username = "test_logged_in_user"
        self.settings = mock.create_autospec(UserSettings)
        self.settings.force_password_change = False
        self.user.settings.return_value = self.settings

        self.request = mock.MagicMock(HttpRequest)
        self.request.user = self.user
        self.request.method = "POST"
        self.request.POST = {"theme": UserSettings.LIGHT}
        self.request.session = {}

    def test_defaults(self):
        expected_context = {
            "successful": True,
            "active_page": "submitsettings",
            "default_sort": "test_filename_sort",
            "theme": UserSettings.LIGHT,
        }

        expected = self.mock_render.return_value
        actual = submitsettings(self.request)
        assert expected == actual

        self.mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )

        assert self.settings.default_sort == "test_filename_sort"
        assert self.settings.binge_mode is False
        assert self.settings.jump_to_last_watched is False

    def test_non_defaults(self):
        self.request.POST = {
            "default_sort": "test_default_sort",
            "binge_mode": "true",
            "jump_to_last": "true",
            "email_field": "test_new_email",
            "theme": "light",
        }

        expected_context = {
            "successful": True,
            "active_page": "submitsettings",
            "default_sort": "test_default_sort",
            "theme": "light",
        }

        expected = self.mock_render.return_value
        actual = submitsettings(self.request)
        assert expected == actual

        self.mock_render.assert_called_once_with(
            self.request, "mediaviewer/settingsresults.html", expected_context
        )

        assert self.settings.default_sort == "test_default_sort"
        assert self.settings.binge_mode is True
        assert self.settings.jump_to_last_watched is True
        assert self.user.email == "test_new_email"

    def test_system_theme_is_persisted_and_returned(self):
        self.request.POST = {"theme": UserSettings.SYSTEM}

        response = submitsettings(self.request)

        assert response == self.mock_render.return_value
        assert self.settings.theme == UserSettings.SYSTEM
        assert self.request.session["theme"] == UserSettings.SYSTEM
        self.mock_render.assert_called_once_with(
            self.request,
            "mediaviewer/settingsresults.html",
            {
                "successful": True,
                "active_page": "submitsettings",
                "default_sort": "test_filename_sort",
                "theme": UserSettings.SYSTEM,
            },
        )

    def test_get_does_not_mutate_settings(self):
        self.request.method = "GET"
        self.request.path = "/mediaviewer/submitsettings/"
        self.user.is_authenticated = True

        response = submitsettings(self.request)

        assert response.status_code == 405
        self.user.settings.assert_not_called()
        self.user.save.assert_not_called()
