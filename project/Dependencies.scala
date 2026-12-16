import sbt._

object Dependencies {
  val awsVersion: String = "2.54.2"
  val scalaTest = "org.scalatest" %% "scalatest" % "3.1.1" % "test"

  val awsDependencies = Seq(
    "software.amazon.awssdk" % "dynamodb" % awsVersion,
    "software.amazon.awssdk" % "dynamodb-enhanced" % awsVersion,
    "software.amazon.awssdk" % "sts" % awsVersion,
    "software.amazon.awssdk" % "ec2" % awsVersion,
    "software.amazon.awssdk" % "cloudwatch" % awsVersion,
    "software.amazon.awssdk" % "s3" % awsVersion,
    "software.amazon.awssdk" % "imds" % awsVersion,
    "software.amazon.awssdk" % "secretsmanager" % awsVersion,
    "com.gu" %% "content-api-client-aws" % "1.0.1",
    "joda-time" % "joda-time" % "2.14.0"
  )

  val pandaVersion = "23.1.0"

  val authDependencies = Seq(
    "com.gu" %% "pan-domain-auth-play_3-0" % pandaVersion,
    "com.gu" %% "hmac-headers" % "2.0.0",
    "com.gu" %% "panda-hmac-play_3-0" % pandaVersion,
    // Panda brings 2.6.0, whose Google API transport ignores the JVM trust store the e2e 2FA mock relies on.
    // Remove once panda's google-api-services-admin-directory depends on 2.9.0 or later.
    "com.google.api-client" % "google-api-client" % "2.9.3"
  )

  val testDependencies = Seq(
    scalaTest,
    "org.scalamock" %% "scalamock" % "4.4.0" % Test
  )

  val logbackDependencies = Seq("net.logstash.logback" % "logstash-logback-encoder" % "6.6")

  val circeVersion = "0.14.17"

  val jsonDependencies = Seq(
    "io.circe" %% "circe-core" % circeVersion,
    "io.circe" %% "circe-generic" % circeVersion,
    "io.circe" %% "circe-parser" % circeVersion,
    "io.circe" %% "circe-generic-extras" % "0.14.4",
    "com.beachape" %% "enumeratum-circe" % "1.7.4"
  )

  val cacheDependencies = Seq(
    "com.github.blemale" %% "scaffeine" % "5.2.1"
  )

  val cryptoDependencies = Seq(
    "org.bouncycastle" % "bcprov-jdk18on" % "1.86"
  )

  val permissionsClientVersion = "8.0.0"

  val permissionsDependencies = Seq(
    "com.gu" %% "editorial-permissions-client" % permissionsClientVersion
  )

  val vulnerabilityFixes = Seq(
    // Addressing vulnerability in 33.4.8-jre. Check if this can be removed once there is a new release of Play
    "com.google.guava" % "guava" % "33.8.0-jre"
  )
}
