Pod::Spec.new do |s|
  s.name           = 'SolcoUltraStream'
  s.version        = '1.0.0'
  s.summary        = 'Apple-native low-latency HEVC/H.264 Ultra Stream transport and Metal display view for Solco Remote Desktop'
  s.description    = 'Direct TLS 1.3 NWConnection (TCP_NODELAY + interactiveVideo/L4S) with VideoToolbox HEVC/H.264 decode and zero-copy AVSampleBufferDisplayLayer rendering.'
  s.author         = 'Solco'
  s.homepage       = 'https://github.com/thewei/solco-mobile'
  s.license        = { :type => 'UNLICENSED' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Network', 'VideoToolbox', 'AVFoundation', 'CoreMedia', 'CoreVideo', 'QuartzCore', 'Security'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '*.{h,m,mm,swift}'
end
