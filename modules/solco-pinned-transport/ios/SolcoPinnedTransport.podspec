Pod::Spec.new do |s|
  s.name           = 'SolcoPinnedTransport'
  s.version        = '1.0.0'
  s.summary        = 'Fingerprint-pinned HTTPS and WebSocket transport for the Solco Host'
  s.description    = 'Pinned HTTPS requests and WebSockets over URLSession for the Go Host v3 (self-signed certificate trusted by its SHA-256 only).'
  s.author         = 'Solco'
  s.homepage       = 'https://github.com/thewei/solco-mobile'
  s.license        = { :type => 'UNLICENSED' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '*.{h,m,mm,swift}'
end
