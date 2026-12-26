# Razorpay's payment page calls the app back by name, so its code must survive shrinking.
-keepattributes *Annotation*
-dontwarn com.razorpay.**
-keep class com.razorpay.** {*;}
-optimizations !method/inlining/*
-keepclasseswithmembers class * {
  public void onPayment*(...);
}
-dontwarn proguard.annotation.**
