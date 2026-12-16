Feature: Signing in to Workflow
  Workflow lets a user in only when pan-domain auth confirms they have Workflow
  access and two-factor authentication, as reported by the mocked Google 2FA check

  Background:
    Given the application stack is running

  Scenario: A user with Workflow access and two-factor authentication can open Workflow
    Given I am a user with Workflow access and two-factor authentication
    When I sign in through the OIDC provider
    And I open the workflow dashboard
    Then I should see the workflow dashboard
  # Evidence: app/controllers/PanDomainAuthActions.scala
  # Evidence: app/controllers/Login.scala
  # Evidence: public/layouts/dashboard/dashboard-create.html
  # Evidence: e2e-tests/fixtures/oidc/users.json
  # Evidence: e2e-tests/fixtures/permissions/permissions.json

  Scenario: A user without Workflow access is denied access to Workflow
    Given I am a user without Workflow access
    When I sign in through the OIDC provider
    Then I should be told I am not valid for use with Workflow
    And I should not be signed in to Workflow
  # Evidence: app/controllers/PanDomainAuthActions.scala
  # Evidence: app/views/login.scala.html
  # Evidence: e2e-tests/fixtures/oidc/users.json
  # Evidence: e2e-tests/fixtures/permissions/permissions.json

  Scenario: A user with Workflow access but without two-factor authentication is denied access to Workflow
    Given I am a user with Workflow access but without two-factor authentication
    When I sign in through the OIDC provider
    Then I should be told I need two-factor authentication to use Workflow
    And I should not be signed in to Workflow
  # Evidence: app/controllers/PanDomainAuthActions.scala
  # Evidence: app/views/login.scala.html
  # Evidence: e2e-tests/fixtures/oidc/users.json
  # Evidence: e2e-tests/fixtures/permissions/permissions.json
